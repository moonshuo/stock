"""“5/10日线温和慢牛爬坡”量化选股与评分系统单元测试与对抗边界测试。"""
from __future__ import annotations

import csv
import datetime as dt
import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd

import slow_climb.data_fetcher as data_fetcher
from slow_climb.config import SlowClimbConfig
from slow_climb.data_fetcher import (
    MarketDataCache,
    _normalize_tencent_volume_shares,
    _slice_effective_trading_bars,
    fetch_kline_tencent_sohu,
    fetch_stock_kline_with_fallback,
    prepare_market_dataset,
)
from slow_climb.exporter import OUTPUT_COLUMNS, export_csv, export_excel, format_console_table
from slow_climb.scorer import (
    assign_grade,
    check_hard_filters,
    classify_board,
    compute_list_days,
    evaluate_stock,
    evaluate_universe,
    is_eligible_universe_code,
    precompute_indicators,
    score_stock,
)


def make_slow_climb_bars(
    n: int = 45,
    *,
    start_price: float = 10.0,
    daily_step: float = 0.008,
    end_date: str = "2026-12-25",
    base_volume: float = 1_000_000.0,
    turnover: float = 3.5,
) -> pd.DataFrame:
    """构造一条标准的温和慢牛爬坡合成日线序列（小阳推升、红肥绿瘦、温和堆量、贴合5日线）。"""
    end_dt = dt.date.fromisoformat(end_date)
    dates: list[str] = []
    cur = end_dt
    while len(dates) < n:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur -= dt.timedelta(days=1)
    dates.reverse()

    rows = []
    price = start_price
    for i, d in enumerate(dates):
        prev_c = price
        # 每 5 天穿插 1 天微幅阴线洗盘（缩量），其余天温和上涨（放量）
        is_mild_pullback = (i >= 5) and (i % 5 == 1) and (i < n - 1)
        pct = -0.004 if is_mild_pullback else daily_step
        close = round(prev_c * (1.0 + pct), 4)
        open_p = round(close * (1.002 if is_mild_pullback else 0.994), 4)
        high = round(max(open_p, close) * 1.004, 4)
        low = round(min(open_p, close) * 0.995, 4)

        # 近5日温和放量，下跌日缩量
        vol_mult = 0.72 if is_mild_pullback else (1.32 if i >= n - 5 else 1.0)
        vol = round(base_volume * vol_mult, 2)
        amt = round(vol * close, 2)
        rows.append(
            {
                "date": d,
                "open": open_p,
                "high": high,
                "low": low,
                "close": close,
                "prev_close": round(prev_c, 4) if i > 0 else round(start_price * 0.995, 4),
                "volume": vol,
                "amount": amt,
                "pct_chg": round((close / prev_c - 1.0) * 100.0, 4) if i > 0 else 0.5,
                "turnover": turnover,
            }
        )
        price = close

    return pd.DataFrame(rows)


class SlowClimbScorerTests(unittest.TestCase):
    def test_ideal_slow_climb_stock_passes_and_scores_high(self) -> None:
        bars = make_slow_climb_bars(45, end_date="2026-12-25")
        res = evaluate_stock(
            bars,
            code="600519",
            name="测试慢牛",
            is_st=False,
            list_date="2020-01-10",
            circ_mv=120.0,
            as_of_date="2026-12-25",
        )
        self.assertTrue(res["passed"], f"应当通过硬性过滤，实际: {res}")
        self.assertGreaterEqual(res["total_score"], 75)
        self.assertIn(res["grade"], {"S级", "A级"})
        self.assertEqual(res["penalty"], 0)
        for col in OUTPUT_COLUMNS:
            self.assertIn(col, res["row"])

    def test_40_bar_truncation_preserves_first_bar_prev_close_and_pos_40(self) -> None:
        # 构造 90 根K线，前 50 根出现极端高位 999 元，后 40 根在 10~13 元温和爬坡
        # 验证截取最后 40 条有效交易日后，前 50 根的极端高点不会污染 pos_40！
        bars = make_slow_climb_bars(90, start_price=10.0, daily_step=0.006, end_date="2026-12-25")
        bars.loc[10, "high"] = 999.0
        df = precompute_indicators(bars, as_of_date="2026-12-25", max_bars=40)
        self.assertEqual(len(df), 40)
        self.assertTrue(pd.notna(df["prev_close"].iloc[0]))
        self.assertTrue(pd.notna(df["pct_chg"].iloc[0]))

        scored = score_stock(df)
        # 若前50根中的 999.0 未被截断，pos_40 会接近 0.003；正确截断为最后40根后单调爬坡处于近40日顶部 (>0.90)
        self.assertGreater(scored["metrics"]["pos_40"], 0.90, "前50根旧高点不应污染近40日 pos_40 分位")
        self.assertEqual(scored["breakdown"]["pos_40"], 3)

        # 若近40日内存在前箱体上沿（模拟近2个月箱体中上沿准备突破），pos_40 落入 [0.35, 0.85] 得 8 分
        df_box = df.copy()
        df_box.loc[10, "high"] = round(float(df_box["close"].iloc[-1]) * 1.08, 4)
        scored_box = score_stock(df_box)
        self.assertTrue(0.35 <= scored_box["metrics"]["pos_40"] <= 0.85)
        self.assertEqual(scored_box["breakdown"]["pos_40"], 8)

    def test_list_date_filter_independent_of_kline_row_count(self) -> None:
        bars = make_slow_climb_bars(40, end_date="2026-12-25")

        # 情况1：K线满 40 行，但基础信息表上市日期仅 119 天 -> 必须被剔除
        list_date_119 = (dt.date(2026, 12, 25) - dt.timedelta(days=119)).isoformat()
        res_young = evaluate_stock(
            bars,
            code="001234",
            name="次新测试",
            list_date=list_date_119,
            circ_mv=80.0,
            as_of_date="2026-12-25",
        )
        self.assertFalse(res_young["passed"])
        self.assertEqual(res_young["reject_reason"], "insufficient_list_days")

        # 情况2：上市刚好满 120 天，且 K 线因节假日仅有 36 行 -> 必须通过次新校验（不依赖K线行数>=120）
        list_date_120 = (dt.date(2026, 12, 25) - dt.timedelta(days=120)).isoformat()
        bars_36 = bars.iloc[-36:].reset_index(drop=True)
        res_mature = evaluate_stock(
            bars_36,
            code="001234",
            name="满百廿天",
            list_date=list_date_120,
            circ_mv=80.0,
            as_of_date="2026-12-25",
        )
        self.assertTrue(res_mature["passed"], f"满120天且36根K线应通过，实际: {res_mature}")

        # 情况3：缺失 list_date 且未提供 list_days -> 严禁回退使用 len(df)，必须返回 missing_list_date
        res_missing = evaluate_stock(
            bars,
            code="001234",
            name="无上市日",
            list_date=None,
            list_days=None,
            circ_mv=80.0,
            as_of_date="2026-12-25",
        )
        self.assertFalse(res_missing["passed"])
        self.assertEqual(res_missing["reject_reason"], "missing_list_date")

    def test_pos_40_exact_threshold_boundaries(self) -> None:
        # 测试 pos_40 在 0.35 与 0.85 精确边界得 8 分，< 0.35 或 > 0.85 得 3 分
        bars = make_slow_climb_bars(40, end_date="2026-12-25")
        df_base = precompute_indicators(bars, max_bars=40)
        close_t = float(df_base["close"].iloc[-1])

        # 令 low_40 = close_t - 3.5, high_40 = close_t + 6.5 => span = 10.0, pos_40 = 3.5 / 10.0 = 0.35 -> 8分
        df_035 = df_base.copy()
        df_035["low"] = close_t - 1.0
        df_035["high"] = close_t + 1.0
        df_035.loc[0, "low"] = close_t - 3.5
        df_035.loc[5, "high"] = close_t + 6.5
        self.assertEqual(score_stock(df_035)["breakdown"]["pos_40"], 8)

        # 令 pos_40 = 0.85 -> 8分
        df_085 = df_base.copy()
        df_085["low"] = close_t - 1.0
        df_085["high"] = close_t + 0.5
        df_085.loc[0, "low"] = close_t - 8.5
        df_085.loc[5, "high"] = close_t + 1.5
        self.assertEqual(score_stock(df_085)["breakdown"]["pos_40"], 8)

        # 令 pos_40 = 0.34 (< 0.35) -> 3分
        df_low = df_base.copy()
        df_low["low"] = close_t - 1.0
        df_low["high"] = close_t + 1.0
        df_low.loc[0, "low"] = close_t - 3.4
        df_low.loc[5, "high"] = close_t + 6.6
        self.assertEqual(score_stock(df_low)["breakdown"]["pos_40"], 3)

        # 令 pos_40 = 0.86 (> 0.85) -> 3分
        df_high = df_base.copy()
        df_high["low"] = close_t - 1.0
        df_high["high"] = close_t + 0.5
        df_high.loc[0, "low"] = close_t - 8.6
        df_high.loc[5, "high"] = close_t + 1.4
        self.assertEqual(score_stock(df_high)["breakdown"]["pos_40"], 3)

        # 防除零：所有 high == low -> 不抛异常，得 3 分
        df_flat = df_base.copy()
        df_flat["low"] = close_t
        df_flat["high"] = close_t
        df_flat["open"] = close_t
        self.assertEqual(score_stock(df_flat)["breakdown"]["pos_40"], 3)

    def test_hard_filters_board_st_mv_limit_up_and_ma10_support(self) -> None:
        bars = make_slow_climb_bars(40, end_date="2026-12-25")

        # 默认仅沪深主板；创业板、科创板、北交所默认均关闭，显式开启才纳入
        self.assertTrue(is_eligible_universe_code("600519"))
        self.assertTrue(is_eligible_universe_code("000837"))
        self.assertFalse(is_eligible_universe_code("300750"))
        self.assertFalse(is_eligible_universe_code("688518"))
        self.assertFalse(is_eligible_universe_code("830799"))
        self.assertTrue(is_eligible_universe_code("300750", include_chinext=True))
        self.assertTrue(is_eligible_universe_code("688518", include_star=True))
        self.assertTrue(is_eligible_universe_code("830799", include_bse=True))
        self.assertEqual(classify_board("688001"), "star")
        self.assertEqual(classify_board("300750"), "chinext")
        self.assertEqual(classify_board("600519"), "main_board")

        # 默认硬过滤直接拒绝创业板 / 科创板 / 北交所
        for non_main in ("300750", "688518", "830799"):
            self.assertEqual(
                evaluate_stock(bars, code=non_main, name="非主板测试", list_date="2018-06-11", circ_mv=100.0)["reject_reason"],
                "excluded_board",
            )

        # ST 排雷
        r_st = evaluate_stock(bars, code="600000", name="*ST测试", list_date="2015-01-01", circ_mv=100.0)
        self.assertEqual(r_st["reject_reason"], "is_st")

        # 市值精确边界 30 / 300 通过，29.99 / 300.01 拒绝
        self.assertTrue(evaluate_stock(bars, code="600000", name="正常", list_date="2015-01-01", circ_mv=30.0)["passed"])
        self.assertTrue(evaluate_stock(bars, code="600000", name="正常", list_date="2015-01-01", circ_mv=300.0)["passed"])
        self.assertEqual(
            evaluate_stock(bars, code="600000", name="正常", list_date="2015-01-01", circ_mv=29.99)["reject_reason"],
            "circ_mv_out_of_range",
        )
        self.assertEqual(
            evaluate_stock(bars, code="600000", name="正常", list_date="2015-01-01", circ_mv=300.01)["reject_reason"],
            "circ_mv_out_of_range",
        )

        # 主板 vs 双创 最新交易日涨停差异（涨幅 11% 在主板视为涨停剔除，在创业板 300xxx 允许通过）
        bars_11 = bars.copy()
        bars_11.loc[len(bars_11) - 1, "pct_chg"] = 11.0
        self.assertEqual(
            evaluate_stock(bars_11, code="600519", name="主板股", list_date="2015-01-01", circ_mv=100.0)["reject_reason"],
            "latest_day_limit_up",
        )
        self.assertTrue(
            evaluate_stock(
                bars_11,
                code="300750",
                name="双创股",
                list_date="2018-06-11",
                circ_mv=100.0,
                config=SlowClimbConfig(include_chinext=True),
            )["passed"]
        )

        # 近10日涨停 > 1 次剔除
        bars_2lu = bars.copy()
        bars_2lu.loc[len(bars_2lu) - 5, "pct_chg"] = 9.95
        bars_2lu.loc[len(bars_2lu) - 3, "pct_chg"] = 9.88
        self.assertEqual(
            evaluate_stock(bars_2lu, code="600519", name="两涨停", list_date="2015-01-01", circ_mv=100.0)["reject_reason"],
            "too_many_recent_limit_ups",
        )

        # 停牌 / 日期错位剔除
        self.assertEqual(
            evaluate_stock(
                bars,
                code="600519",
                name="停牌错位",
                list_date="2015-01-01",
                circ_mv=100.0,
                as_of_date="2026-12-28",
            )["reject_reason"],
            "suspended_or_date_mismatch",
        )

    def test_no_future_data_leakage_when_as_of_date_specified(self) -> None:
        bars_full = make_slow_climb_bars(50, end_date="2026-12-25")
        cutoff_date = str(bars_full["date"].iloc[-6])
        bars_truncated = bars_full[bars_full["date"] <= cutoff_date].copy()

        # 篡改未来 5 天为连续跌停崩盘，验证 as_of_date=cutoff_date 时绝不受未来数据污染
        bars_mutated_future = bars_full.copy()
        bars_mutated_future.loc[bars_mutated_future["date"] > cutoff_date, "close"] = 1.0
        bars_mutated_future.loc[bars_mutated_future["date"] > cutoff_date, "low"] = 1.0

        res_clean = evaluate_stock(
            bars_truncated,
            code="000001",
            name="平安",
            list_date="1991-04-03",
            circ_mv=150.0,
            as_of_date=cutoff_date,
        )
        res_with_future = evaluate_stock(
            bars_mutated_future,
            code="000001",
            name="平安",
            list_date="1991-04-03",
            circ_mv=150.0,
            as_of_date=cutoff_date,
        )
        self.assertEqual(res_clean["passed"], res_with_future["passed"])
        self.assertEqual(res_clean["total_score"], res_with_future["total_score"])
        self.assertEqual(res_clean["metrics"], res_with_future["metrics"])

    def test_trial_washout_bonus_and_risk_penalties_and_zero_floor(self) -> None:
        bars = make_slow_climb_bars(40, end_date="2026-12-25")
        # 在过去第 20 个交易日（index = 20）注入一次 +7.8% 主力试盘，且随后回调 >= 2% 后重新爬坡企稳
        trial_idx = len(bars) - 20
        trial_close = float(bars.loc[trial_idx, "close"]) * 1.06
        bars.loc[trial_idx, "pct_chg"] = 7.8
        bars.loc[trial_idx, "close"] = round(trial_close, 4)
        bars.loc[trial_idx, "high"] = round(trial_close * 1.005, 4)
        # 确保 k+1 回调超过 2%
        bars.loc[trial_idx + 1, "close"] = round(trial_close * 0.96, 4)

        df = precompute_indicators(bars, max_bars=40)
        scored = score_stock(df)
        self.assertEqual(scored["breakdown"]["trial_washout"], 7)
        self.assertIsNotNone(scored["metrics"]["trial_date"])

        # 注入放量滞涨 (-15) 与近3日破坏性大阴线 (-10) = -25 分
        bars_risk = bars.copy()
        last_i = len(bars_risk) - 1
        # 近3日之倒数第2日实体跌幅 > 3%
        c_prev = float(bars_risk.loc[last_i - 1, "close"])
        bars_risk.loc[last_i - 1, "open"] = round(c_prev / 0.96, 4)  # (open - close)/open = 4% > 3%
        bars_risk.loc[last_i - 1, "high"] = bars_risk.loc[last_i - 1, "open"]
        # 最新日成交量暴增 > VMA5 * 2.2 且带 >3% 长上影线
        bars_risk.loc[last_i, "volume"] = 8_000_000.0
        bars_risk.loc[last_i, "high"] = round(float(bars_risk.loc[last_i, "close"]) * 1.045, 4)

        df_risk = precompute_indicators(bars_risk, max_bars=40)
        scored_risk = score_stock(df_risk)
        self.assertEqual(scored_risk["penalty"], 25)
        self.assertEqual(len(scored_risk["penalty_reasons"]), 2)

        # 验证极端扣分最低扣至 0 分，绝不出现负分
        extreme_cfg = SlowClimbConfig(vol_stag_penalty=200, bad_bear_penalty=200)
        scored_floor = score_stock(df_risk, config=extreme_cfg)
        self.assertEqual(scored_floor["total_score"], 0)

    def test_no_down_days_ud_ratio_and_grade_boundaries(self) -> None:
        # 近10日无下跌日 -> 阳放阴缩直接得 10 分
        bars = make_slow_climb_bars(40, end_date="2026-12-25")
        for idx in range(len(bars) - 10, len(bars)):
            bars.loc[idx, "pct_chg"] = 0.8
        df = precompute_indicators(bars, max_bars=40)
        scored = score_stock(df)
        self.assertEqual(scored["breakdown"]["ud_vol"], 10)
        self.assertEqual(scored["metrics"]["ud_ratio"], "无下跌日")

        # 评级边界
        self.assertEqual(assign_grade(85), "S级")
        self.assertEqual(assign_grade(84), "A级")
        self.assertEqual(assign_grade(75), "A级")
        self.assertEqual(assign_grade(74), "B级")
        self.assertEqual(assign_grade(65), "B级")
        self.assertEqual(assign_grade(64), "C级")

    def test_sqlite_cache_resume_and_csv_excel_exports(self) -> None:
        bars = make_slow_climb_bars(42, end_date="2026-12-25")
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cache = MarketDataCache(tmp_dir / "test_cache.sqlite")
            cache.save_universe_snapshot(
                [
                    {
                        "code": "000001",
                        "name": "平安银行",
                        "is_st": False,
                        "list_date": "1991-04-03",
                        "circ_mv": 180.0,
                        "latest_price": 12.5,
                        "latest_pct_chg": 1.1,
                        "latest_volume": 1200000.0,
                        "latest_turnover": 3.2,
                        "snapshot_date": "2026-12-25",
                        "source": "unit_test",
                    }
                ]
            )
            sliced = _slice_effective_trading_bars(bars.to_dict("records"), end_date="2026-12-25", max_bars=40)
            self.assertEqual(len(sliced), 40)
            cache.save_stock_bars_batch([("000001", "2026-12-25", sliced, True)])
            self.assertIn("000001", cache.get_synced_codes("2026-12-25", min_bars=30))

            loaded = cache.load_bars_for_codes(["000001"], as_of_date="2026-12-25", calendar_days=65, limit_per_code=40)
            self.assertEqual(len(loaded["000001"]), 40)

            eval_res = evaluate_universe(
                [
                    {
                        "code": "000001",
                        "name": "平安银行",
                        "is_st": False,
                        "list_date": "1991-04-03",
                        "circ_mv": 180.0,
                        "bars": loaded["000001"],
                    }
                ],
                as_of_date="2026-12-25",
            )
            self.assertEqual(eval_res["selected_count"], 1)
            rows = [c["row"] for c in eval_res["candidates"]]

            # 验证控制台表格渲染
            table_str = format_console_table(rows, top_n=20)
            self.assertIn("000001", table_str)
            self.assertIn("平安银行", table_str)

            # 验证 CSV 导出
            csv_path = export_csv(rows, tmp_dir / "slow_climb_20261225.csv")
            with csv_path.open("r", encoding="utf-8-sig") as f:
                reader = list(csv.DictReader(f))
            self.assertEqual(len(reader), 1)
            self.assertEqual(reader[0]["代码"], "000001")
            self.assertEqual(tuple(reader[0].keys()), OUTPUT_COLUMNS)

            # 验证原生 .xlsx OpenXML 结构完整性与前导零保留
            xlsx_path = export_excel(rows, tmp_dir / "slow_climb_20261225.xlsx", summary={"as_of_date": "2026-12-25"})
            self.assertTrue(zipfile.is_zipfile(xlsx_path))
            with zipfile.ZipFile(xlsx_path, "r") as zf:
                names = set(zf.namelist())
                self.assertIn("xl/workbook.xml", names)
                self.assertIn("xl/worksheets/sheet1.xml", names)
                self.assertIn("xl/worksheets/sheet2.xml", names)
                root = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
                xml_text = ET.tostring(root, encoding="unicode")
                self.assertIn("000001", xml_text)
                self.assertIn("平安银行", xml_text)

    def test_tencent_newfqkline_inline_turnover_and_mirror_fallback(self) -> None:
        called_urls: list[str] = []
        mock_payload = {
            "code": 0,
            "data": {
                "sh600000": {
                    "qfqday": [
                        ["2026-10-16", "10.00", "10.10", "10.15", "9.95", "300000.00", {}, "0.10", "30300.00", ""],
                        ["2026-12-25", "10.83", "10.90", "11.00", "10.81", "401138.00", {}, "0.12", "43850.36", ""],
                        ["2026-12-28", "10.97", "11.10", "11.13", "10.88", "615603.00", {}, "0.18", "67815.49", ""],
                    ]
                }
            },
        }

        def fake_http_get(url: str, **kwargs):
            called_urls.append(url)
            if "web.ifzq.gtimg.cn" in url:
                raise RuntimeError("HTTP Error 501")
            return json.dumps(mock_payload)

        with patch.object(data_fetcher, "_http_get", side_effect=fake_http_get):
            bars = fetch_kline_tencent_sohu("600000", end_date="2026-12-28", calendar_days=65, max_bars=40)

        # 验证必须走 newfqkline/get（绝不调用废弃 501 的 /app/fqkline/get），且内置换手率/成交额齐备时不触发搜狐请求
        self.assertTrue(all("/newfqkline/get" in u for u in called_urls))
        self.assertTrue(all("sohu.com" not in u for u in called_urls))
        self.assertEqual(len(bars), 2)  # 2026-10-16 在 65 自然日窗口前，仅用于推导首日 prev_close
        self.assertAlmostEqual(bars[0]["prev_close"], 10.10, places=4)
        self.assertAlmostEqual(bars[-1]["close"], 11.10, places=4)
        self.assertAlmostEqual(bars[-1]["turnover"], 0.18, places=4)
        self.assertAlmostEqual(bars[-1]["amount"], 67815.49 * 10000.0, places=1)

    def test_ma10_support_allows_up_to_two_breaks(self) -> None:
        base = make_slow_climb_bars(40, end_date="2026-12-25")

        def make_breaks(break_offsets: list[int]) -> pd.DataFrame:
            df = base.copy()
            # 先算 MA10，将指定历史交易日收盘压到 MA10 * 0.96（明显低于 MA10 * 0.99）
            ma10_ref = df["close"].rolling(10).mean()
            for offset in break_offsets:
                idx = len(df) - offset
                df.loc[idx, "close"] = round(float(ma10_ref.iloc[idx]) * 0.96, 4)
                df.loc[idx, "low"] = min(float(df.loc[idx, "low"]), float(df.loc[idx, "close"]) * 0.99)
                df.loc[idx, "open"] = max(float(df.loc[idx, "open"]), float(df.loc[idx, "close"]))
            return df

        for offsets in ([], [10], [10, 9]):
            res = evaluate_stock(
                make_breaks(offsets),
                code="000837",
                name="主板支撑测试",
                list_date="1998-09-28",
                circ_mv=100.0,
            )
            self.assertTrue(res["passed"], f"破位 {len(offsets)} 次应通过，实际: {res}")

        res_3 = evaluate_stock(
            make_breaks([10, 9, 8]),
            code="000837",
            name="主板支撑测试",
            list_date="1998-09-28",
            circ_mv=100.0,
        )
        self.assertFalse(res_3["passed"])
        self.assertEqual(res_3["reject_reason"], "broke_ma10_support")

    def test_save_stock_bars_batch_replace_history_preserves_newer_dates(self) -> None:
        bars_full = make_slow_climb_bars(42, end_date="2026-12-29").to_dict("records")
        hist_cutoff = bars_full[35]["date"]
        older_slice = bars_full[:36]
        with tempfile.TemporaryDirectory() as tmp:
            cache = MarketDataCache(Path(tmp) / "preserve_newer.sqlite")
            cache.save_stock_bars_batch([("000837", bars_full[-1]["date"], bars_full, True)])
            # 以较早 target_date 回填 replace_history=True，不得删除 date > hist_cutoff 的更新日期缓存
            cache.save_stock_bars_batch([("000837", hist_cutoff, older_slice, True)])
            latest_loaded = cache.load_bars_for_codes(["000837"], as_of_date=bars_full[-1]["date"])
            self.assertEqual(str(latest_loaded["000837"].iloc[-1]["date"]), bars_full[-1]["date"])
            self.assertEqual(len(latest_loaded["000837"]), 40)

    def test_tencent_recent_date_omits_bounds_and_truncates_future_bars(self) -> None:
        today_str = dt.datetime.now(data_fetcher.CN_TZ).strftime("%Y-%m-%d")
        future_str = (dt.datetime.now(data_fetcher.CN_TZ).date() + dt.timedelta(days=1)).isoformat()
        recent_urls: list[str] = []
        hist_urls: list[str] = []

        recent_payload = {
            "code": 0,
            "data": {
                "sh603507": {
                    "qfqday": [
                        ["2026-12-28", "19.10", "19.66", "20.12", "18.78", "94943.00", {}, "4.02", "18494.47", ""],
                        [today_str, "19.51", "19.06", "19.58", "18.83", "71129", {}, "3.01", "13574", ""],
                        [future_str, "20.00", "20.50", "20.60", "19.90", "80000", {}, "3.50", "16000", ""],
                    ]
                }
            },
        }

        def fake_recent(url: str, **kwargs):
            recent_urls.append(url)
            return json.dumps(recent_payload)

        with patch.object(data_fetcher, "_http_get", side_effect=fake_recent):
            bars = fetch_kline_tencent_sohu("603507", end_date=today_str, calendar_days=65, max_bars=40)

        self.assertTrue(any("day,,," in u for u in recent_urls))
        self.assertEqual(bars[-1]["date"], today_str)
        self.assertTrue(all(b["date"] <= today_str for b in bars))

        hist_end = (dt.datetime.now(data_fetcher.CN_TZ).date() - dt.timedelta(days=30)).isoformat()
        hist_payload = {
            "code": 0,
            "data": {
                "sh603507": {
                    "qfqday": [
                        [hist_end, "18.00", "18.20", "18.30", "17.90", "50000.00", {}, "2.10", "9050.00", ""],
                    ]
                }
            },
        }

        def fake_hist(url: str, **kwargs):
            hist_urls.append(url)
            return json.dumps(hist_payload)

        with patch.object(data_fetcher, "_http_get", side_effect=fake_hist):
            fetch_kline_tencent_sohu("603507", end_date=hist_end, calendar_days=65, max_bars=40)

        self.assertTrue(any(f",{hist_end}," in u for u in hist_urls))

    def test_tencent_volume_unit_normalization_and_cache_repair(self) -> None:
        # 科创板 688558：腾讯返回的是“股”，不得再乘 100
        star_vol = _normalize_tencent_volume_shares(
            4_298_159.0,
            code="688558",
            close=31.61,
            amount=13440.0 * 10000.0,
        )
        self.assertAlmostEqual(star_vol, 4_298_159.0, places=1)

        # 主板 000001：腾讯返回的是“手”，应乘以 100 换算为股
        main_vol = _normalize_tencent_volume_shares(
            1_366_157.0,
            code="000001",
            close=12.14,
            amount=165392.0 * 10000.0,
        )
        self.assertAlmostEqual(main_vol, 136_615_700.0, places=1)

        # 缺失成交额时回退按板块判断
        self.assertAlmostEqual(
            _normalize_tencent_volume_shares(500_000.0, code="688001", close=20.0, amount=None),
            500_000.0,
            places=1,
        )
        self.assertAlmostEqual(
            _normalize_tencent_volume_shares(5_000.0, code="600000", close=10.0, amount=None),
            500_000.0,
            places=1,
        )

        # 验证 MarketDataCache 初始化时自动幂等修复历史 100 倍虚大科创板记录
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "repair.sqlite"
            cache = MarketDataCache(db_path)
            cache.save_stock_bars_batch(
                [
                    (
                        "688558",
                        "2026-12-28",
                        [
                            {
                                "date": "2026-12-28",
                                "open": 29.88,
                                "high": 31.48,
                                "low": 29.80,
                                "close": 30.39,
                                "prev_close": 29.99,
                                "volume": 362_781_600.0,  # 误乘 100 后的虚大成交量
                                "amount": 111_593_200.0,
                                "pct_chg": 1.33,
                                "turnover": 2.75,
                                "source": "tencent_newfqkline",
                            }
                        ],
                        True,
                    )
                ]
            )
            reopened = MarketDataCache(db_path)
            bars = reopened.load_bars_for_codes(["688558"], as_of_date="2026-12-28")
            self.assertAlmostEqual(float(bars["688558"].iloc[-1]["volume"]), 3_627_816.0, places=1)
            # 再次重开不应二次除 100
            reopened_again = MarketDataCache(db_path)
            bars2 = reopened_again.load_bars_for_codes(["688558"], as_of_date="2026-12-28")
            self.assertAlmostEqual(float(bars2["688558"].iloc[-1]["volume"]), 3_627_816.0, places=1)

    def test_expect_end_date_rejects_stale_fallback_bars(self) -> None:
        stale_bars = [
            {
                "date": "2026-12-28",
                "open": 10.0,
                "high": 10.2,
                "low": 9.9,
                "close": 10.1,
                "prev_close": 10.0,
                "volume": 1_000_000.0,
                "amount": 10_100_000.0,
                "pct_chg": 1.0,
                "turnover": 2.0,
                "source": "mock",
            }
        ]
        with patch.object(data_fetcher, "fetch_kline_tencent_sohu", return_value=stale_bars), \
             patch.object(data_fetcher, "fetch_kline_tonghuashun", return_value=stale_bars), \
             patch.object(data_fetcher, "fetch_kline_eastmoney", return_value=stale_bars):
            with self.assertRaises(RuntimeError) as ctx:
                fetch_stock_kline_with_fallback(
                    "603507",
                    end_date="2026-12-29",
                    expect_end_date=True,
                )
            self.assertIn("last_bar=2026-12-28<2026-12-29", str(ctx.exception))
            # 非 expect_end_date 场景（例如历史停牌股）仍允许返回早于 end_date 的最后交易日
            fallback = fetch_stock_kline_with_fallback(
                "603507",
                end_date="2026-12-29",
                expect_end_date=False,
            )
            self.assertEqual(fallback[-1]["date"], "2026-12-28")

    def test_prepare_market_dataset_qt_fast_append_and_ex_dividend_refresh(self) -> None:
        hist_bars_df = make_slow_climb_bars(40, end_date="2026-12-28")
        hist_records = hist_bars_df.to_dict("records")
        for r in hist_records:
            r["amount"] = r["close"] * r["volume"]
            r["source"] = "tencent_newfqkline"
        last_close = float(hist_records[-1]["close"])

        with tempfile.TemporaryDirectory() as tmp:
            cache = MarketDataCache(Path(tmp) / "fast_append.sqlite")
            # 构造 000001（无除权可极速追加）、000002（除权必须全量刷新）、000003（陈旧断点必须重拉）
            for c in ("000001", "000002", "000003"):
                cache.save_stock_bars_batch([(c, "2026-12-28", hist_records, True)])
            # 模拟 000003 被污染的 2026-12-29 断点（last_bar_date='2026-12-28'）
            with cache._connect() as conn:
                conn.execute(
                    "INSERT INTO sync_checkpoint (code, target_date, bar_count, last_bar_date, source, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    ("000003", "2026-12-29", 40, "2026-12-28", "tencent_newfqkline", "2026-12-29T07:00:00+00:00"),
                )

            basic_table = {f"{i:06d}": {"code": f"{i:06d}", "name": f"股{i}", "list_date": "2010-01-01"} for i in range(1, 1005)}
            quote_rows = [
                {
                    "code": "000001",
                    "name": "平安测试",
                    "is_st": False,
                    "list_date": "2010-01-01",
                    "circ_mv": 100.0,
                    "latest_open": round(last_close, 2),
                    "latest_high": round(last_close * 1.02, 2),
                    "latest_low": round(last_close * 0.99, 2),
                    "latest_price": round(last_close * 1.01, 2),
                    "latest_prev_close": round(last_close, 2),  # 无除权
                    "latest_pct_chg": 1.0,
                    "latest_volume": 1_200_000.0,
                    "latest_amount": 1_200_000.0 * last_close * 1.01,
                    "latest_turnover": 3.0,
                    "snapshot_date": "2026-12-29",
                    "source": "exchange_basic+tencent",
                },
                {
                    "code": "000002",
                    "name": "除权测试",
                    "is_st": False,
                    "list_date": "2010-01-01",
                    "circ_mv": 100.0,
                    "latest_open": round(last_close * 0.9, 2),
                    "latest_high": round(last_close * 0.92, 2),
                    "latest_low": round(last_close * 0.89, 2),
                    "latest_price": round(last_close * 0.91, 2),
                    "latest_prev_close": round(last_close * 0.9, 2),  # 发生除权，diff > 0.011
                    "latest_pct_chg": 1.1,
                    "latest_volume": 1_200_000.0,
                    "latest_amount": 1_200_000.0 * last_close * 0.91,
                    "latest_turnover": 3.0,
                    "snapshot_date": "2026-12-29",
                    "source": "exchange_basic+tencent",
                },
                {
                    "code": "000003",
                    "name": "陈旧断点测试",
                    "is_st": False,
                    "list_date": "2010-01-01",
                    "circ_mv": 100.0,
                    "latest_open": round(last_close, 2),
                    "latest_high": round(last_close * 1.02, 2),
                    "latest_low": round(last_close * 0.99, 2),
                    "latest_price": round(last_close * 1.01, 2),
                    "latest_prev_close": round(last_close, 2),  # 陈旧断点也可安全追加
                    "latest_pct_chg": 1.0,
                    "latest_volume": 1_200_000.0,
                    "latest_amount": 1_200_000.0 * last_close * 1.01,
                    "latest_turnover": 3.0,
                    "snapshot_date": "2026-12-29",
                    "source": "exchange_basic+tencent",
                },
            ]
            # 预先存入基础表避免联网
            cache.save_universe_snapshot(list(basic_table.values()))
            fetched_codes: list[str] = []

            def fake_fallback(code: str, **kwargs):
                fetched_codes.append(code)
                full_bars = list(hist_records) + [
                    {
                        "date": "2026-12-29",
                        "open": round(last_close * 0.9, 2),
                        "high": round(last_close * 0.92, 2),
                        "low": round(last_close * 0.89, 2),
                        "close": round(last_close * 0.91, 2),
                        "prev_close": round(last_close * 0.9, 2),
                        "volume": 1_200_000.0,
                        "amount": 1_200_000.0 * last_close * 0.91,
                        "pct_chg": 1.1,
                        "turnover": 3.0,
                        "source": "tencent_newfqkline",
                    }
                ]
                return full_bars[-40:]

            with patch.object(data_fetcher, "fetch_official_exchange_basic_table", return_value=basic_table), \
                 patch.object(data_fetcher, "fetch_tencent_batch_quotes", return_value=quote_rows), \
                 patch.object(
                     data_fetcher,
                     "fetch_kline_tencent_sohu",
                     return_value=[{"date": "2026-12-28"}, {"date": "2026-12-29"}],
                 ), \
                 patch.object(data_fetcher, "fetch_stock_kline_with_fallback", side_effect=fake_fallback):
                res = prepare_market_dataset(
                    as_of_date="2026-12-29",
                    codes=["000001", "000002", "000003"],
                    cache=cache,
                    workers=2,
                )

            self.assertEqual(res["sync_stats"]["qt_fast_appended"], 2)  # 000001 与 000003
            self.assertEqual(fetched_codes, ["000002"])  # 除权股票必须走全量刷新
            self.assertEqual(res["sync_stats"]["fetched_ok"], 1)
            self.assertEqual(res["sync_stats"]["fetched_failed"], 0)
            for item in res["universe_items"]:
                self.assertEqual(str(item["bars"].iloc[-1]["date"]), "2026-12-29")


if __name__ == "__main__":
    unittest.main()
