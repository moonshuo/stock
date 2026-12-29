#!/usr/bin/env python3
"""无未来数据泄漏回测脚本：评估“量价共振 · 趋势初现”选股策略在指定区间的表现与因子相关性。

示例用法：
  python3 scripts/backtest_slow_climb.py --start-date 2026-11-01 --end-date 2026-11-30
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import math
import sqlite3
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from slow_climb.config import SlowClimbConfig
from slow_climb.data_fetcher import (
    MarketDataCache,
    infer_historical_circ_mv,
    prepare_market_dataset,
)
from slow_climb.scorer import (
    compute_list_days,
    evaluate_stock,
    is_eligible_universe_code,
    is_st_name,
)

TARGETS = [
    ("ret_5d", "5日收盘收益%"),
    ("ret_10d", "10日收盘收益%"),
    ("max_close_ret_5d", "5日内收盘最高%"),
    ("max_close_ret_10d", "10日内收盘最高%"),
]

FEATURES = [
    ("total_score", "总分"),
    ("ma_score", "均线分(30)"),
    ("kline_score", "趋势/K线分(25)"),
    ("vol_score", "量价分(30)"),
    ("pos_score", "位置分(15)"),
    ("penalty", "扣分"),
    ("ret_10_pct", "近10日涨幅%"),
    ("slope_5_pct", "5日线斜率%"),
    ("bias_5_pct", "5日乖离%"),
    ("eff_r2", "趋势流畅度R²"),
    ("worst_drop_10_pct", "近10日最大跌幅%"),
    ("vol_stack", "堆量比(VMA5/10)"),
    ("turn_expand", "换手放大倍数"),
    ("avg_turn_5_pct", "5日均换手%"),
    ("norm_ud_ratio_num", "标准化阳放阴缩"),
    ("pos_40", "40日价格分位"),
    ("base_drawdown_pct", "前期回撤%"),
    ("base_rebound_pct", "距底反弹%"),
    ("circ_mv", "流通市值(亿)"),
]


def _safe_float(v: Any) -> float | None:
    if v is None:
        return None
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _round_or_none(v: Any, digits: int = 3) -> float | None:
    f = _safe_float(v)
    return round(f, digits) if f is not None else None


def _summarize_returns(df: pd.DataFrame) -> dict[str, Any]:
    out: dict[str, Any] = {"count": int(len(df))}
    if df.empty:
        return out
    for col in [
        "ret_5d",
        "ret_10d",
        "max_close_ret_5d",
        "max_close_ret_10d",
        "min_close_ret_10d",
        "open_ret_5d",
        "open_ret_10d",
        "open_max_close_10d",
    ]:
        if col not in df.columns:
            continue
        s = pd.to_numeric(df[col], errors="coerce").dropna()
        if s.empty:
            continue
        out[col] = {
            "n": int(len(s)),
            "mean": round(float(s.mean()), 2),
            "median": round(float(s.median()), 2),
            "win_rate_pct": round(float((s > 0).mean() * 100.0), 1),
            "p25": round(float(s.quantile(0.25)), 2),
            "p75": round(float(s.quantile(0.75)), 2),
            "min": round(float(s.min()), 2),
            "max": round(float(s.max()), 2),
        }
    return out


def _ensure_pre_history(cache: MarketDataCache, cfg: SlowClimbConfig, start_date: str) -> None:
    with sqlite3.connect(cache.db_path) as conn:
        cov = conn.execute(
            """
            SELECT COUNT(*) FROM (
                SELECT code, MIN(date) mn, MAX(date) mx
                FROM daily_qfq_bars
                GROUP BY code
                HAVING mn <= '2026-09-30' AND mx >= '2026-12-14'
            )
            """
        ).fetchone()[0]
    print(f"[预检] 覆盖 <=2026-09-30 且 >=2026-12-14 的股票数: {cov}", flush=True)
    if cov >= 1500:
        return
    print(f"[同步] 正在补拉截至 {start_date} 的历史前复权K线（不影响后续11-03~12-29数据）...", flush=True)
    # 选取 2026-11-02 作为补拉截止日（首个11月交易日），不影响后续日期K线
    sync_date = "2026-11-02" if start_date <= "2026-11-05" else start_date
    ds = prepare_market_dataset(
        as_of_date=sync_date,
        config=cfg,
        cache=cache,
        workers=10,
        refresh=False,
        local_only=False,
        pre_filter_snapshot=True,
    )
    print(f"[同步完成] {json.dumps(ds['sync_stats'], ensure_ascii=False)}", flush=True)


def _load_all_bars(cache: MarketDataCache, cfg: SlowClimbConfig) -> tuple[list[dict[str, Any]], dict[str, pd.DataFrame], list[str]]:
    meta_rows = cache.load_universe_snapshot()
    eligible = [
        m for m in meta_rows
        if is_eligible_universe_code(
            m["code"],
            include_chinext=cfg.include_chinext,
            include_star=cfg.include_star,
            include_bse=cfg.include_bse,
        )
        and not (cfg.exclude_st and (m["is_st"] or is_st_name(m["name"])))
    ]
    codes = {m["code"] for m in eligible}
    with sqlite3.connect(cache.db_path) as conn:
        df_all = pd.read_sql_query(
            """
            SELECT code, date, open, high, low, close, prev_close, volume, amount, pct_chg, turnover
            FROM daily_qfq_bars
            ORDER BY code, date
            """,
            conn,
        )
    df_all = df_all[df_all["code"].isin(codes)].copy()
    bars_by_code: dict[str, pd.DataFrame] = {}
    for code, grp in df_all.groupby("code", sort=False):
        bars_by_code[str(code)] = grp.reset_index(drop=True)
    all_dates = sorted(df_all["date"].dropna().astype(str).unique().tolist())
    return eligible, bars_by_code, all_dates


def _compute_correlations(df: pd.DataFrame) -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {}
    for t_col, t_label in TARGETS:
        rows = []
        for f_col, f_label in FEATURES:
            if f_col not in df.columns or t_col not in df.columns:
                continue
            sub = pd.DataFrame({
                "x": pd.to_numeric(df[f_col], errors="coerce"),
                "y": pd.to_numeric(df[t_col], errors="coerce"),
            }).dropna()
            if len(sub) < 10 or sub["x"].nunique() < 2 or sub["y"].nunique() < 2:
                continue
            pear = float(sub["x"].corr(sub["y"], method="pearson"))
            spear = float(sub["x"].corr(sub["y"], method="spearman"))
            rows.append({
                "feature": f_col,
                "label": f_label,
                "n": int(len(sub)),
                "pearson": round(pear, 4),
                "spearman": round(spear, 4),
            })
        rows.sort(key=lambda r: abs(r["spearman"]), reverse=True)
        result[t_col] = rows
    return result


def _group_stats(df: pd.DataFrame, col: str) -> list[dict[str, Any]]:
    rows = []
    for key, grp in df.groupby(col, dropna=False):
        s = _summarize_returns(grp)
        rows.append({
            "group": str(key),
            "count": s["count"],
            "ret_5d_mean": s.get("ret_5d", {}).get("mean"),
            "ret_5d_win": s.get("ret_5d", {}).get("win_rate_pct"),
            "ret_10d_mean": s.get("ret_10d", {}).get("mean"),
            "ret_10d_win": s.get("ret_10d", {}).get("win_rate_pct"),
            "max_close_10d_mean": s.get("max_close_ret_10d", {}).get("mean"),
            "max_close_10d_med": s.get("max_close_ret_10d", {}).get("median"),
        })
    rows.sort(key=lambda r: (r["ret_10d_mean"] is None, -(r["ret_10d_mean"] or 0)))
    return rows


def _tertile_stats(df: pd.DataFrame, col: str, label: str) -> list[dict[str, Any]]:
    s = pd.to_numeric(df[col], errors="coerce")
    valid = df[s.notna()].copy()
    valid["_val"] = s[s.notna()]
    if len(valid) < 30 or valid["_val"].nunique() < 3:
        return []
    try:
        bins = pd.qcut(valid["_val"], q=3, duplicates="drop")
    except ValueError:
        return []
    labels = ["低分位", "中分位", "高分位"]
    unique_cats = list(bins.cat.categories)
    if len(unique_cats) == 3:
        valid["_bucket"] = [f"{labels[i]} {unique_cats[i]}" for i in bins.cat.codes]
    else:
        valid["_bucket"] = bins.astype(str)
    rows = []
    for cat_idx, cat in enumerate(unique_cats):
        bname = f"{labels[cat_idx]} {cat}" if len(unique_cats) == 3 else str(cat)
        grp = valid[valid["_bucket"] == bname]
        sm = _summarize_returns(grp)
        rows.append({
            "factor": label,
            "bucket": bname,
            "count": sm["count"],
            "ret_5d_mean": sm.get("ret_5d", {}).get("mean"),
            "ret_5d_win": sm.get("ret_5d", {}).get("win_rate_pct"),
            "ret_10d_mean": sm.get("ret_10d", {}).get("mean"),
            "ret_10d_win": sm.get("ret_10d", {}).get("win_rate_pct"),
            "max_close_10d_mean": sm.get("max_close_ret_10d", {}).get("mean"),
        })
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="量价共振策略历史回测与因子相关性分析")
    parser.add_argument("--start-date", default="2026-11-01")
    parser.add_argument("--end-date", default="2026-11-30")
    parser.add_argument("--min-score", type=float, default=65.0)
    parser.add_argument("--skip-sync", action="store_true")
    parser.add_argument("--dedup-days", type=int, default=5, help="去重口径：同股票在N个交易日内只保留首次入选")
    parser.add_argument("--out-prefix", default=str(ROOT_DIR / "output" / "slow_climb" / "backtest_202611"))
    args = parser.parse_args()

    cfg = SlowClimbConfig.from_overrides({"min_output_score": args.min_score})
    cache = MarketDataCache()

    if not args.skip_sync:
        _ensure_pre_history(cache, cfg, args.start_date)

    print("[加载] 正在将全市场日线载入内存...", flush=True)
    eligible, bars_by_code, all_dates = _load_all_bars(cache, cfg)
    test_dates = [d for d in all_dates if args.start_date <= d <= args.end_date]
    date_idx_map = {d: i for i, d in enumerate(all_dates)}
    print(f"[准备] 主板非ST标的数={len(eligible)} | 回测区间交易日数={len(test_dates)} ({test_dates[0]} ~ {test_dates[-1]})", flush=True)

    # 预构建各股票 numpy 日期数组与前向切片加速
    records: list[dict[str, Any]] = []
    daily_counts: dict[str, int] = {}

    for t_date in test_dates:
        day_sel = 0
        for meta in eligible:
            code = meta["code"]
            full_df = bars_by_code.get(code)
            if full_df is None or full_df.empty:
                continue
            # 严格截取历史数据 date <= t_date（无未来数据泄漏）
            hist_mask = full_df["date"] <= t_date
            if not hist_mask.any():
                continue
            hist_df = full_df.loc[hist_mask]
            if len(hist_df) < cfg.min_indicator_bars:
                continue
            last_hist = hist_df.iloc[-1]
            if str(last_hist["date"]) != t_date:
                continue

            # 历史市值估算（与 data_fetcher.py 完全一致）
            circ_mv = infer_historical_circ_mv(hist_df)
            if circ_mv is None or not (cfg.min_circ_mv <= round(circ_mv, 9) <= cfg.max_circ_mv):
                continue

            list_date = meta.get("list_date")
            list_days = compute_list_days(list_date, t_date)

            res = evaluate_stock(
                hist_df,
                code=code,
                name=meta.get("name", ""),
                is_st=False,
                list_days=list_days,
                list_date=list_date,
                circ_mv=circ_mv,
                as_of_date=t_date,
                config=cfg,
            )
            if not res["passed"] or res["total_score"] < args.min_score:
                continue

            day_sel += 1
            entry_close = float(last_hist["close"])
            fwd = full_df.loc[full_df["date"] > t_date].head(10).reset_index(drop=True)

            ret_5d = ret_10d = max_c5 = max_c10 = min_c10 = None
            open_ret_5d = open_ret_10d = open_max_c10 = None
            next_open = float(fwd.iloc[0]["open"]) if len(fwd) >= 1 and _safe_float(fwd.iloc[0]["open"]) and float(fwd.iloc[0]["open"]) > 0 else None

            if len(fwd) >= 5 and entry_close > 0:
                closes_5 = fwd["close"].iloc[:5].astype(float)
                ret_5d = (float(closes_5.iloc[4]) / entry_close - 1.0) * 100.0
                max_c5 = (float(closes_5.max()) / entry_close - 1.0) * 100.0
                if next_open:
                    open_ret_5d = (float(closes_5.iloc[4]) / next_open - 1.0) * 100.0

            if len(fwd) >= 10 and entry_close > 0:
                closes_10 = fwd["close"].iloc[:10].astype(float)
                ret_10d = (float(closes_10.iloc[9]) / entry_close - 1.0) * 100.0
                max_c10 = (float(closes_10.max()) / entry_close - 1.0) * 100.0
                min_c10 = (float(closes_10.min()) / entry_close - 1.0) * 100.0
                if next_open:
                    open_ret_10d = (float(closes_10.iloc[9]) / next_open - 1.0) * 100.0
                    open_max_c10 = (float(closes_10.max()) / next_open - 1.0) * 100.0

            m = res["metrics"]
            norm_ud_num = _safe_float(m.get("norm_ud_ratio"))
            records.append({
                "date": t_date,
                "date_idx": date_idx_map[t_date],
                "code": code,
                "name": meta.get("name", ""),
                "grade": res["grade"],
                "trend_mode": m.get("trend_mode"),
                "base_trigger": m.get("base_trigger") or "无",
                "trig_base": "底部反转" in str(m.get("base_trigger") or ""),
                "trig_trial": "试盘洗盘" in str(m.get("base_trigger") or ""),
                "trig_breakout": "新高突破" in str(m.get("base_trigger") or ""),
                "total_score": res["total_score"],
                "ma_score": res["ma_score"],
                "kline_score": res["kline_score"],
                "vol_score": res["vol_score"],
                "pos_score": res["pos_score"],
                "penalty": res["penalty"],
                "entry_close": round(entry_close, 3),
                "next_open": round(next_open, 3) if next_open else None,
                "circ_mv": round(circ_mv, 2),
                "ret_10_pct": m.get("ret_10_pct"),
                "slope_5_pct": m.get("slope_5_pct"),
                "bias_5_pct": m.get("bias_5_pct"),
                "eff_r2": m.get("eff_r2"),
                "worst_drop_10_pct": m.get("worst_drop_10_pct"),
                "vol_stack": m.get("vol_stack"),
                "turn_expand": m.get("turn_expand"),
                "avg_turn_5_pct": m.get("avg_turn_5_pct"),
                "norm_ud_ratio_num": norm_ud_num,
                "pos_40": m.get("pos_40"),
                "base_drawdown_pct": m.get("base_drawdown_pct"),
                "base_rebound_pct": m.get("base_rebound_pct"),
                "fwd_bars": int(len(fwd)),
                "ret_5d": _round_or_none(ret_5d, 2),
                "ret_10d": _round_or_none(ret_10d, 2),
                "max_close_ret_5d": _round_or_none(max_c5, 2),
                "max_close_ret_10d": _round_or_none(max_c10, 2),
                "min_close_ret_10d": _round_or_none(min_c10, 2),
                "open_ret_5d": _round_or_none(open_ret_5d, 2),
                "open_ret_10d": _round_or_none(open_ret_10d, 2),
                "open_max_close_10d": _round_or_none(open_max_c10, 2),
            })
        daily_counts[t_date] = day_sel
        print(f"  {t_date}: 入选 {day_sel} 只", flush=True)

    df_all_sig = pd.DataFrame(records)
    if df_all_sig.empty:
        print("回测区间内无任何入选信号。")
        return

    # 去重首次入选口径（同股票在 dedup_days 个交易日内只保留第一次）
    last_seen: dict[str, int] = {}
    keep_mask = []
    for row in df_all_sig.itertuples(index=False):
        prev_idx = last_seen.get(row.code)
        if prev_idx is None or (row.date_idx - prev_idx) > args.dedup_days:
            keep_mask.append(True)
            last_seen[row.code] = row.date_idx
        else:
            keep_mask.append(False)
    df_dedup = df_all_sig.loc[keep_mask].copy().reset_index(drop=True)

    # 相关性分析（使用全信号口径 & 去重口径）
    corr_all = _compute_correlations(df_all_sig)
    corr_dedup = _compute_correlations(df_dedup)

    # 按分组统计
    grade_stats = _group_stats(df_all_sig, "grade")
    mode_stats = _group_stats(df_all_sig, "trend_mode")
    trigger_stats = []
    for t_col, t_name in [("trig_base", "底部反转"), ("trig_trial", "试盘洗盘"), ("trig_breakout", "新高突破")]:
        sm = _summarize_returns(df_all_sig[df_all_sig[t_col] == True])
        trigger_stats.append({
            "group": t_name,
            "count": sm["count"],
            "ret_5d_mean": sm.get("ret_5d", {}).get("mean"),
            "ret_5d_win": sm.get("ret_5d", {}).get("win_rate_pct"),
            "ret_10d_mean": sm.get("ret_10d", {}).get("mean"),
            "ret_10d_win": sm.get("ret_10d", {}).get("win_rate_pct"),
            "max_close_10d_mean": sm.get("max_close_ret_10d", {}).get("mean"),
            "max_close_10d_med": sm.get("max_close_ret_10d", {}).get("median"),
        })

    # 对 10日收盘收益 Spearman 绝对值 Top 3 因子做 3 分位对比
    top3_features = corr_all.get("ret_10d", [])[:3]
    tertile_reports = {}
    for item in top3_features:
        tertile_reports[item["feature"]] = _tertile_stats(df_all_sig, item["feature"], item["label"])

    # 导出文件
    out_prefix = Path(args.out_prefix)
    out_prefix.parent.mkdir(parents=True, exist_ok=True)
    csv_path = out_prefix.with_suffix(".csv")
    json_path = out_prefix.parent / f"{out_prefix.name}_summary.json"

    df_all_sig.drop(columns=["date_idx"]).to_csv(csv_path, index=False, encoding="utf-8-sig")

    summary = {
        "start_date": args.start_date,
        "end_date": args.end_date,
        "trading_days": len(test_dates),
        "daily_counts": daily_counts,
        "all_signals": _summarize_returns(df_all_sig),
        "dedup_signals": _summarize_returns(df_dedup),
        "dedup_days": args.dedup_days,
        "correlations_all": corr_all,
        "correlations_dedup": corr_dedup,
        "group_by_grade": grade_stats,
        "group_by_trend_mode": mode_stats,
        "group_by_trigger": trigger_stats,
        "top3_factor_tertiles_ret_10d": tertile_reports,
        "csv_path": str(csv_path),
    }
    json_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    # 控制台报告输出
    print("\n================ 回测汇总报告 ================")
    print(f"区间: {test_dates[0]} ~ {test_dates[-1]} ({len(test_dates)} 个交易日)")
    print(f"全信号总数: {summary['all_signals']['count']} | 去重首次入选(>{args.dedup_days}日): {summary['dedup_signals']['count']}")
    for tag, sm in [("全信号", summary["all_signals"]), ("去重首次", summary["dedup_signals"])]:
        print(f"\n[{tag} · 信号日收盘买入]")
        for k, lbl in [("ret_5d", "5日收盘收益"), ("ret_10d", "10日收盘收益"), ("max_close_ret_5d", "5日收盘最高"), ("max_close_ret_10d", "10日收盘最高"), ("min_close_ret_10d", "10日收盘最低")]:
            st = sm.get(k, {})
            if st:
                print(f"  {lbl:8s}: 均值 {st['mean']:+6.2f}% | 中位 {st['median']:+6.2f}% | 胜率 {st['win_rate_pct']:5.1f}% | P25={st['p25']:+6.2f}% P75={st['p75']:+6.2f}% (n={st['n']})")
        print(f"[{tag} · 次日开盘买入参考]")
        for k, lbl in [("open_ret_5d", "5日收盘收益"), ("open_ret_10d", "10日收盘收益"), ("open_max_close_10d", "10日收盘最高")]:
            st = sm.get(k, {})
            if st:
                print(f"  {lbl:8s}: 均值 {st['mean']:+6.2f}% | 中位 {st['median']:+6.2f}% | 胜率 {st['win_rate_pct']:5.1f}%")

    print("\n--- 相关性 Top 10（全信号口径，按 |Spearman| 排序）---")
    for t_col, t_label in TARGETS:
        print(f"\n目标: {t_label}")
        for r in corr_all.get(t_col, [])[:10]:
            print(f"  {r['label']:14s}: Spearman={r['spearman']:+.4f} | Pearson={r['pearson']:+.4f} (n={r['n']})")

    print("\n--- 分级表现（全信号）---")
    for r in grade_stats:
        print(f"  {r['group']:4s} (n={r['count']:3d}): 5日={r['ret_5d_mean']}% (胜{r['ret_5d_win']}%) | 10日={r['ret_10d_mean']}% (胜{r['ret_10d_win']}%) | 10日最高={r['max_close_10d_mean']}% (中位{r['max_close_10d_med']}%)")

    print("\n--- 趋势形态表现（全信号）---")
    for r in mode_stats:
        print(f"  {r['group']:6s} (n={r['count']:3d}): 5日={r['ret_5d_mean']}% (胜{r['ret_5d_win']}%) | 10日={r['ret_10d_mean']}% (胜{r['ret_10d_win']}%) | 10日最高={r['max_close_10d_mean']}%")

    print("\n--- 触发标签表现（全信号，可重叠）---")
    for r in trigger_stats:
        print(f"  {r['group']:6s} (n={r['count']:3d}): 5日={r['ret_5d_mean']}% (胜{r['ret_5d_win']}%) | 10日={r['ret_10d_mean']}% (胜{r['ret_10d_win']}%) | 10日最高={r['max_close_10d_mean']}%")

    print("\n--- 10日收益相关性 Top3 因子 3分位对比 ---")
    for feat, rows in tertile_reports.items():
        if not rows:
            continue
        print(f"\n因子: {rows[0]['factor']}")
        for r in rows:
            print(f"  {r['bucket']:24s} (n={r['count']:3d}): 5日={r['ret_5d_mean']}% | 10日={r['ret_10d_mean']}% (胜{r['ret_10d_win']}%) | 10日最高={r['max_close_10d_mean']}%")

    print(f"\n导出CSV : {csv_path}")
    print(f"导出JSON: {json_path}")


if __name__ == "__main__":
    main()
