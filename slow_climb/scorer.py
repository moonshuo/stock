"""纯函数实现“5/10日线温和慢牛爬坡”前置过滤、四维量化评分与风险扣分。

严格遵守时间序列无未来数据泄漏约束：
- 当传入 `as_of_date` 时，仅允许观察 `date <= as_of_date` 的日线记录，并截取最后 `fetch_bars`（默认 40）条有效交易日数据；
- 次新股过滤严格基于股票基础信息表中的 `list_date`（上市日期）或显式 `list_days` 判断是否满 120 天，绝不依赖 K 线行数；
- 若最新一根 K 线日期不等于 `as_of_date`，视为当日停牌或缺失行情，不予通过硬性过滤；
- 所有衍生比率在阈值比较前消除 IEEE-754 二进制浮点尾差（保留 9 位小数精度）。
"""
from __future__ import annotations

import datetime as dt
import math
import re
from typing import Any

import numpy as np
import pandas as pd

from .config import DEFAULT_CONFIG, SlowClimbConfig

OUTPUT_COLUMNS: tuple[str, ...] = (
    "代码",
    "名称",
    "评级",
    "总分",
    "均线分",
    "K线分",
    "量价分",
    "位置分",
    "扣分",
    "最新价",
    "5日乖离%",
    "10日涨幅%",
    "5日均换手%",
    "流通市值(亿)",
)

ST_NAME_PATTERN = re.compile(r"(\*?ST|S\*ST|SST|退)", re.IGNORECASE)


def normalize_code(code: Any) -> str:
    digits = "".join(ch for ch in str(code or "") if ch.isdigit())
    return digits.zfill(6)[-6:] if digits else ""


def classify_board(code: str) -> str:
    """识别股票所属市场板块：main_board / chinext / star / bse / other。"""
    pure = normalize_code(code)
    if len(pure) != 6:
        return "other"
    if pure.startswith(("900", "200", "400", "420")):
        return "other"
    if pure.startswith(("688", "689")):
        return "star"
    if pure.startswith(("300", "301")):
        return "chinext"
    if pure.startswith(("600", "601", "603", "605", "000", "001", "002", "003")):
        return "main_board"
    if pure.startswith(("82", "83", "87", "88", "43", "920")):
        return "bse"
    return "other"


def is_eligible_universe_code(
    code: str,
    *,
    include_chinext: bool = False,
    include_star: bool = False,
    include_bse: bool = False,
) -> bool:
    board = classify_board(code)
    if board == "main_board":
        return True
    if board == "chinext":
        return bool(include_chinext)
    if board == "star":
        return bool(include_star)
    if board == "bse":
        return bool(include_bse)
    return False


def is_st_name(name: str) -> bool:
    return bool(ST_NAME_PATTERN.search(str(name or "").strip()))


def limit_up_threshold_pct(code: str, config: SlowClimbConfig = DEFAULT_CONFIG) -> float:
    board = classify_board(code)
    if board in {"chinext", "star"}:
        return config.dual_innov_limit_up_pct
    if board == "bse":
        return config.bse_limit_up_pct
    return config.main_board_limit_up_pct


def compute_list_days(list_date: str | None, ref_date: str) -> int | None:
    """由基础信息表中的上市日期（YYYY-MM-DD 或 YYYYMMDD）与目标交易日计算上市自然日天数。"""
    if not list_date:
        return None
    digits = "".join(ch for ch in str(list_date) if ch.isdigit())
    if len(digits) != 8:
        return None
    try:
        d_list = dt.date(int(digits[:4]), int(digits[4:6]), int(digits[6:8]))
        d_ref = dt.date.fromisoformat(str(ref_date).strip()[:10])
        return (d_ref - d_list).days
    except ValueError:
        return None


def _r9(value: float) -> float:
    """消除二进制浮点边界误差（如 (10.45-10)/10 = 0.04500000000000002）。"""
    return round(float(value), 9)


def assign_grade(total_score: float, config: SlowClimbConfig = DEFAULT_CONFIG) -> str:
    score = _r9(total_score)
    if score >= config.grade_s_min:
        return "S级"
    if score >= config.grade_a_min:
        return "A级"
    if score >= config.grade_b_min:
        return "B级"
    return "C级"


def precompute_indicators(
    bars: pd.DataFrame,
    *,
    as_of_date: str | None = None,
    max_bars: int | None = None,
) -> pd.DataFrame:
    """清洗并截取最后 `max_bars`（默认配置 40）条有效交易日数据，预计算 MA5/10/20/30 与 VMA5/10。

    仅保留 `date <= as_of_date` 的记录，严禁观察未来数据。
    """
    if bars is None or bars.empty:
        return pd.DataFrame()

    required = ("date", "open", "high", "low", "close", "volume")
    for col in required:
        if col not in bars.columns:
            raise ValueError(f"缺少必需日K字段: {col}")

    df = bars.copy()
    df["date"] = pd.to_datetime(df["date"], errors="coerce").dt.strftime("%Y-%m-%d")
    df = df[df["date"].notna()]
    if as_of_date:
        target = str(as_of_date).strip()[:10]
        df = df[df["date"] <= target]
    if df.empty:
        return df

    df = df.sort_values("date").drop_duplicates("date", keep="last").reset_index(drop=True)

    for col in ("open", "high", "low", "close", "volume"):
        df[col] = pd.to_numeric(df[col], errors="coerce")

    if "amount" in df.columns:
        df["amount"] = pd.to_numeric(df["amount"], errors="coerce")
    else:
        df["amount"] = np.nan

    if "turnover" in df.columns:
        df["turnover"] = pd.to_numeric(df["turnover"], errors="coerce")
    else:
        df["turnover"] = np.nan

    if "prev_close" in df.columns:
        prev_col = pd.to_numeric(df["prev_close"], errors="coerce")
        shifted = df["close"].shift(1)
        df["prev_close"] = prev_col.where(prev_col > 0, shifted)
    else:
        df["prev_close"] = df["close"].shift(1)

    computed_pct = np.where(
        df["prev_close"] > 0,
        (df["close"] / df["prev_close"] - 1.0) * 100.0,
        np.nan,
    )
    if "pct_chg" in df.columns:
        raw_pct = pd.to_numeric(df["pct_chg"], errors="coerce")
        df["pct_chg"] = raw_pct.where(raw_pct.notna(), computed_pct)
    else:
        df["pct_chg"] = computed_pct

    # 剔除历史停牌空K线（volume <= 0），保留最新一行以便硬过滤准确识别当日停牌
    if len(df) > 1:
        hist_mask = (df.index == len(df) - 1) | (df["volume"] > 0)
        df = df[hist_mask].reset_index(drop=True)
        missing_prev = df["prev_close"].isna() | (df["prev_close"] <= 0)
        if missing_prev.any():
            df.loc[missing_prev, "prev_close"] = df["close"].shift(1).loc[missing_prev]
        missing_pct = df["pct_chg"].isna() & (df["prev_close"] > 0)
        if missing_pct.any():
            df.loc[missing_pct, "pct_chg"] = (
                df.loc[missing_pct, "close"] / df.loc[missing_pct, "prev_close"] - 1.0
            ) * 100.0

    # 截取最后 max_bars（例如 40）条有效交易日数据；在截断前补齐首行 prev_close / pct_chg 以免首日振幅/涨跌幅丢失
    if max_bars is not None and max_bars > 0 and len(df) > max_bars:
        df = df.iloc[-max_bars:].reset_index(drop=True)

    df["MA5"] = df["close"].rolling(5, min_periods=5).mean()
    df["MA10"] = df["close"].rolling(10, min_periods=10).mean()
    df["MA20"] = df["close"].rolling(20, min_periods=20).mean()
    df["MA30"] = df["close"].rolling(30, min_periods=30).mean()

    df["VMA5"] = df["volume"].rolling(5, min_periods=5).mean()
    df["VMA10"] = df["volume"].rolling(10, min_periods=10).mean()

    return df


def check_hard_filters(
    df: pd.DataFrame,
    *,
    code: str,
    name: str = "",
    is_st: bool | None = None,
    list_days: int | None = None,
    list_date: str | None = None,
    circ_mv: float | None = None,
    as_of_date: str | None = None,
    config: SlowClimbConfig = DEFAULT_CONFIG,
) -> tuple[bool, str]:
    """第一阶段：前置硬性过滤（一票否决，全部满足才返回 (True, 'pass')）。

    次新股过滤仅依据基础信息表中的 `list_date`（或由 `list_date` 算得的 `list_days`），绝不使用 K 线行数替代。
    """
    pure_code = normalize_code(code)
    if not is_eligible_universe_code(
        pure_code,
        include_chinext=config.include_chinext,
        include_star=config.include_star,
        include_bse=config.include_bse,
    ):
        return False, "excluded_board"

    st_flag = is_st_name(name) if is_st is None else (bool(is_st) or is_st_name(name))
    if config.exclude_st and st_flag:
        return False, "is_st"

    if df is None or df.empty:
        return False, "empty_bars"

    latest = df.iloc[-1]
    ref_date = str(as_of_date).strip()[:10] if as_of_date else str(latest["date"])

    # 次新股判断：读取基础信息表上市日期判断是否满 120 天（严禁以 len(df) 替代）
    resolved_list_days = list_days if list_days is not None else compute_list_days(list_date, ref_date)
    if resolved_list_days is None:
        return False, "missing_list_date"
    if int(resolved_list_days) < config.min_list_days:
        return False, "insufficient_list_days"

    if as_of_date and str(latest["date"]) != ref_date:
        return False, "suspended_or_date_mismatch"

    vol_latest = float(latest["volume"]) if pd.notna(latest["volume"]) else 0.0
    if not (math.isfinite(vol_latest) and vol_latest > 0):
        return False, "suspended"

    if len(df) < config.min_indicator_bars:
        return False, "insufficient_indicator_bars"

    for col in ("open", "high", "low", "close"):
        val = float(latest[col]) if pd.notna(latest[col]) else float("nan")
        if not (math.isfinite(val) and val > 0):
            return False, "invalid_price"

    mv = float(circ_mv) if circ_mv is not None and pd.notna(circ_mv) else float("nan")
    if not math.isfinite(mv) or not (config.min_circ_mv <= _r9(mv) <= config.max_circ_mv):
        return False, "circ_mv_out_of_range"

    # 2. 多头趋势基础: close > MA5 > MA10 > MA20 且 MA5_t > MA5_{t-1}, MA10_t > MA10_{t-1}
    prev = df.iloc[-2]
    close_t = float(latest["close"])
    ma5_t, ma10_t, ma20_t = float(latest["MA5"]), float(latest["MA10"]), float(latest["MA20"])
    ma5_prev, ma10_prev = float(prev["MA5"]), float(prev["MA10"])

    if not all(math.isfinite(v) and v > 0 for v in (ma5_t, ma10_t, ma20_t, ma5_prev, ma10_prev)):
        return False, "ma_unavailable"

    if not (close_t > ma5_t > ma10_t > ma20_t):
        return False, "not_bull_ma_alignment"

    if not (ma5_t > ma5_prev and ma10_t > ma10_prev):
        return False, "short_ma_not_rising"

    # 3. 防追高：5日乖离率 & 涨停限制
    bias_5_ratio = _r9((close_t - ma5_t) / ma5_t)
    if not (config.min_bias_5_filter <= bias_5_ratio <= config.max_bias_5_filter):
        return False, "bias_5_out_of_range"

    recent_lim_window = df.iloc[-config.limit_up_lookback_days :]
    if recent_lim_window["pct_chg"].isna().any():
        return False, "missing_pct_chg"

    lim_pct = limit_up_threshold_pct(pure_code, config)
    latest_pct = _r9(float(latest["pct_chg"]))
    if latest_pct >= lim_pct:
        return False, "latest_day_limit_up"

    limit_up_days = int((recent_lim_window["pct_chg"].map(_r9) >= lim_pct).sum())
    if limit_up_days > config.max_limit_up_count_10d:
        return False, "too_many_recent_limit_ups"

    # 4. 支撑有效性：近10日收盘跌破 MA10 * 0.99 的天数不超过允许上限（默认最多 2 次）
    support_window = df.iloc[-config.ma10_support_days :]
    if support_window["MA10"].isna().any() or support_window["close"].isna().any():
        return False, "missing_ma10_window"

    support_floor = (support_window["MA10"] * config.ma10_support_tolerance).map(_r9)
    closes_10 = support_window["close"].map(_r9)
    break_days = int((closes_10 < support_floor).sum())
    if break_days > config.ma10_support_max_breaks:
        return False, "broke_ma10_support"

    return True, "pass"


def score_stock(
    df: pd.DataFrame,
    *,
    config: SlowClimbConfig = DEFAULT_CONFIG,
) -> dict[str, Any]:
    """第二阶段 & 第三阶段：对已预计算指标的日线序列（40个交易日窗口）计算四维得分与风险扣分。"""
    if len(df) < config.min_indicator_bars:
        raise ValueError(f"评分至少需要 {config.min_indicator_bars} 根有效K线，当前仅 {len(df)} 根")

    latest = df.iloc[-1]
    prev = df.iloc[-2]
    close_t = float(latest["close"])
    open_t = float(latest["open"])
    high_t = float(latest["high"])
    ma5_t = float(latest["MA5"])
    ma10_t = float(latest["MA10"])
    ma20_t = float(latest["MA20"])
    ma30_t = float(latest["MA30"]) if pd.notna(latest["MA30"]) else float("nan")
    ma20_prev = float(prev["MA20"]) if pd.notna(prev["MA20"]) else float("nan")

    # ================= 维度一：均线趋势与贴合度（30分） =================
    # 1.1 均线多头完整度（10分）
    if (
        math.isfinite(ma30_t)
        and math.isfinite(ma20_prev)
        and (ma5_t > ma10_t > ma20_t > ma30_t)
        and (ma20_t > ma20_prev)
    ):
        s_ma_bull = config.ma_full_bull_score
    elif ma5_t > ma10_t > ma20_t:
        s_ma_bull = config.ma_partial_bull_score
    else:
        s_ma_bull = 0

    # 1.2 10日线爬坡斜率健康度（10分）
    ma10_ago = float(df["MA10"].iloc[-1 - config.slope_10_lookback])
    if math.isfinite(ma10_ago) and ma10_ago > 0:
        slope_10 = _r9((ma10_t / ma10_ago - 1.0) * 100.0)
        if config.slope_10_best_min <= slope_10 <= config.slope_10_best_max:
            s_slope_10 = config.slope_10_best_score
        elif (
            config.slope_10_mid_low_min <= slope_10 < config.slope_10_best_min
            or config.slope_10_best_max < slope_10 <= config.slope_10_mid_high_max
        ):
            s_slope_10 = config.slope_10_mid_score
        else:
            s_slope_10 = config.slope_10_other_score
    else:
        slope_10 = 0.0
        s_slope_10 = config.slope_10_other_score

    # 1.3 5日线贴合度 / 低乖离（10分）
    bias_5 = _r9((close_t - ma5_t) / ma5_t * 100.0) if ma5_t > 0 else 0.0
    if 0.0 <= bias_5 <= config.bias_5_best_max:
        s_bias_5 = config.bias_5_best_score
    elif config.bias_5_best_max < bias_5 <= config.bias_5_mid_max:
        s_bias_5 = config.bias_5_mid_score
    elif config.bias_5_mid_max < bias_5 <= config.bias_5_low_max:
        s_bias_5 = config.bias_5_low_score
    else:
        s_bias_5 = 0

    ma_score = s_ma_bull + s_slope_10 + s_bias_5

    # ================= 维度二：K线控盘与小阳推升形态（30分） =================
    # 2.1 阳线占比 / 红肥绿瘦（10分）
    win_up = df.iloc[-config.up_days_window :]
    up_mask = (win_up["close"] >= win_up["open"]) | (win_up["pct_chg"] > 0)
    up_days = int(up_mask.sum())
    if up_days >= config.up_days_high_min:
        s_up_days = config.up_days_high_score
    elif up_days == config.up_days_mid_count:
        s_up_days = config.up_days_mid_score
    elif up_days == config.up_days_low_count:
        s_up_days = config.up_days_low_score
    else:
        s_up_days = 0

    # 2.2 子项A：近10日累计涨幅（5分）
    close_10_ago = float(df["close"].iloc[-1 - config.ret_10_lookback])
    if math.isfinite(close_10_ago) and close_10_ago > 0:
        ret_10 = _r9((close_t / close_10_ago - 1.0) * 100.0)
        if config.ret_10_best_min <= ret_10 <= config.ret_10_best_max:
            s_ret_10 = config.ret_10_best_score
        elif (
            config.ret_10_mid_low_min <= ret_10 < config.ret_10_best_min
            or config.ret_10_best_max < ret_10 <= config.ret_10_mid_high_max
        ):
            s_ret_10 = config.ret_10_mid_score
        else:
            s_ret_10 = 0
    else:
        ret_10 = 0.0
        s_ret_10 = 0

    # 2.2 子项B：近10日日均振幅（5分）
    win_amp = df.iloc[-config.amp_10_window :]
    valid_prev = win_amp["prev_close"] > 0
    if valid_prev.all():
        amps = (win_amp["high"] - win_amp["low"]) / win_amp["prev_close"] * 100.0
        avg_amp_10 = _r9(float(amps.mean()))
        if avg_amp_10 <= config.amp_10_best_max:
            s_amp_10 = config.amp_10_best_score
        elif config.amp_10_best_max < avg_amp_10 <= config.amp_10_mid_max:
            s_amp_10 = config.amp_10_mid_score
        else:
            s_amp_10 = 0
    else:
        avg_amp_10 = float("nan")
        s_amp_10 = 0

    # 2.3 上影线压制检测（10分）
    win_upper = df.iloc[-config.upper_shadow_window :]
    body_top = np.maximum(win_upper["open"].to_numpy(dtype=float), win_upper["close"].to_numpy(dtype=float))
    upper_wicks = np.maximum(0.0, win_upper["high"].to_numpy(dtype=float) - body_top)
    closes_5 = win_upper["close"].to_numpy(dtype=float)
    avg_upper = _r9(float(np.mean(upper_wicks / closes_5 * 100.0)))
    if avg_upper <= config.upper_shadow_best_max:
        s_upper = config.upper_shadow_best_score
    elif config.upper_shadow_best_max < avg_upper <= config.upper_shadow_mid_max:
        s_upper = config.upper_shadow_mid_score
    else:
        s_upper = 0

    kline_score = s_up_days + s_ret_10 + s_amp_10 + s_upper

    # ================= 维度三：量价结构与温和堆量（25分） =================
    # 3.1 温和堆量比（10分）
    vma5_t = float(latest["VMA5"]) if pd.notna(latest["VMA5"]) else 0.0
    vma10_t = float(latest["VMA10"]) if pd.notna(latest["VMA10"]) else 0.0
    if math.isfinite(vma5_t) and math.isfinite(vma10_t) and vma10_t > 0:
        vol_stack = _r9(vma5_t / vma10_t)
        if config.vol_stack_best_min <= vol_stack <= config.vol_stack_best_max:
            s_vol_stack = config.vol_stack_best_score
        elif (
            config.vol_stack_mid_low_min <= vol_stack < config.vol_stack_best_min
            or config.vol_stack_best_max < vol_stack <= config.vol_stack_mid_high_max
        ):
            s_vol_stack = config.vol_stack_mid_score
        else:
            s_vol_stack = 0
    else:
        vol_stack = 0.0
        s_vol_stack = 0

    # 3.2 阳放阴缩健康度（10分）
    win_ud = df.iloc[-config.ud_vol_window :]
    up_vols = win_ud.loc[win_ud["pct_chg"] > 0, "volume"]
    down_vols = win_ud.loc[win_ud["pct_chg"] <= 0, "volume"]
    if len(down_vols) == 0:
        ud_ratio: float | None = None
        s_ud_vol = config.ud_no_down_days_score
    elif len(up_vols) == 0 or float(down_vols.mean()) <= 0:
        ud_ratio = 0.0
        s_ud_vol = 0
    else:
        ud_ratio = _r9(float(up_vols.mean() / down_vols.mean()))
        if ud_ratio >= config.ud_ratio_best_min:
            s_ud_vol = config.ud_ratio_best_score
        elif config.ud_ratio_mid_min <= ud_ratio < config.ud_ratio_best_min:
            s_ud_vol = config.ud_ratio_mid_score
        else:
            s_ud_vol = 0

    # 3.3 换手率舒适区（5分）
    turn_slice = df["turnover"].iloc[-config.turn_5_window :]
    if turn_slice.notna().all():
        avg_turn_5 = _r9(float(turn_slice.mean()))
        if config.turn_5_best_min <= avg_turn_5 <= config.turn_5_best_max:
            s_turn_5 = config.turn_5_best_score
        elif (
            config.turn_5_mid_low_min <= avg_turn_5 < config.turn_5_best_min
            or config.turn_5_best_max < avg_turn_5 <= config.turn_5_mid_high_max
        ):
            s_turn_5 = config.turn_5_mid_score
        else:
            s_turn_5 = 0
    else:
        avg_turn_5 = float("nan")
        s_turn_5 = 0

    vol_score = s_vol_stack + s_ud_vol + s_turn_5

    # ================= 维度四：筹码位置与启动前兆（15分） =================
    # 4.1 近 40 个交易日价格分位 pos_40（8分）
    # pos_40 = (close - min(low_40)) / (max(high_40) - min(low_40))
    # 0.35 <= pos_40 <= 0.85 得 8 分；< 0.35 或 > 0.85 得 3 分
    win_40 = df.iloc[-config.pos_40_window :]
    low_40 = float(win_40["low"].min())
    high_40 = float(win_40["high"].max())
    span_40 = high_40 - low_40
    if math.isfinite(span_40) and span_40 > 0:
        pos_40 = _r9((close_t - low_40) / span_40)
        if config.pos_40_best_min <= pos_40 <= config.pos_40_best_max:
            s_pos_40 = config.pos_40_best_score
        else:
            s_pos_40 = config.pos_40_other_score
    else:
        pos_40 = 0.0
        s_pos_40 = config.pos_40_other_score

    # 4.2 试盘洗盘加分项（7分）
    # 过去第 11 到第 35 个交易日（即倒数第35根至倒数第11根：index in [N - 35, N - 11]）
    n_bars = len(df)
    start_idx = max(0, n_bars - config.trial_window_start)
    end_idx_exclusive = max(0, n_bars - config.trial_window_end + 1)
    pullback_end_exclusive = n_bars - config.trial_pullback_end_offset

    trial_matched_date: str | None = None
    trial_matched_pct: float | None = None
    if close_t >= _r9(ma10_t):
        for k in range(start_idx, end_idx_exclusive):
            pct_k = float(df["pct_chg"].iloc[k]) if pd.notna(df["pct_chg"].iloc[k]) else float("nan")
            if not math.isfinite(pct_k) or _r9(pct_k) < config.trial_min_pct_chg:
                continue
            if k + 1 >= pullback_end_exclusive:
                continue
            trial_close = float(df["close"].iloc[k])
            trial_low = float(df["low"].iloc[k])
            if not (trial_close > 0 and close_t >= _r9(trial_low)):
                continue
            pullback_closes = df["close"].iloc[k + 1 : pullback_end_exclusive]
            if pullback_closes.empty:
                continue
            min_pullback_close = float(pullback_closes.min())
            pullback_ratio = _r9((trial_close - min_pullback_close) / trial_close)
            if pullback_ratio >= config.trial_min_pullback_ratio:
                trial_matched_date = str(df["date"].iloc[k])
                trial_matched_pct = round(pct_k, 2)
                break

    s_trial = config.trial_bonus_score if trial_matched_date is not None else 0
    pos_score = s_pos_40 + s_trial

    # ================= 第三阶段：风险扣分项 =================
    penalty = 0
    penalty_reasons: list[str] = []

    # 5.1 放量滞涨预警（-15分）：volume > VMA5 * 2.2 且（收阴线 close < open 或 上影线占比 > 0.03）
    vol_latest = float(latest["volume"])
    upper_ratio_latest = _r9(max(0.0, high_t - max(open_t, close_t)) / close_t) if close_t > 0 else 0.0
    is_vol_stag = (
        vma5_t > 0
        and _r9(vol_latest) > _r9(vma5_t * config.vol_stag_vol_mult)
        and (close_t < open_t or upper_ratio_latest > config.vol_stag_upper_ratio)
    )
    if is_vol_stag:
        penalty += config.vol_stag_penalty
        penalty_reasons.append("放量滞涨预警(-15)")

    # 5.2 近期破坏性阴线（-10分）：近3个交易日内出现过 (open - close) / open > 0.03
    win_bear = df.iloc[-config.bad_bear_window :]
    valid_opens = win_bear["open"] > 0
    bear_ratios = np.where(
        valid_opens,
        (win_bear["open"] - win_bear["close"]) / win_bear["open"],
        0.0,
    )
    is_bad_bear = any(_r9(float(r)) > config.bad_bear_body_ratio for r in bear_ratios)
    if is_bad_bear:
        penalty += config.bad_bear_penalty
        penalty_reasons.append("近期破坏性阴线(-10)")

    raw_total = ma_score + kline_score + vol_score + pos_score
    total_score = max(0, raw_total - penalty)
    grade = assign_grade(total_score, config)

    return {
        "total_score": total_score,
        "raw_total_score": raw_total,
        "grade": grade,
        "ma_score": ma_score,
        "kline_score": kline_score,
        "vol_score": vol_score,
        "pos_score": pos_score,
        "penalty": penalty,
        "penalty_reasons": penalty_reasons,
        "metrics": {
            "close": round(close_t, 2),
            "ma5": round(ma5_t, 3),
            "ma10": round(ma10_t, 3),
            "ma20": round(ma20_t, 3),
            "ma30": round(ma30_t, 3) if math.isfinite(ma30_t) else None,
            "slope_10_pct": round(slope_10, 2),
            "bias_5_pct": round(bias_5, 2),
            "up_days_10": up_days,
            "ret_10_pct": round(ret_10, 2),
            "avg_amp_10_pct": round(avg_amp_10, 2) if math.isfinite(avg_amp_10) else None,
            "avg_upper_5_pct": round(avg_upper, 2),
            "vol_stack": round(vol_stack, 3),
            "ud_ratio": round(ud_ratio, 3) if ud_ratio is not None else "无下跌日",
            "avg_turn_5_pct": round(avg_turn_5, 2) if math.isfinite(avg_turn_5) else None,
            "pos_40": round(pos_40, 3),
            "trial_date": trial_matched_date,
            "trial_pct_chg": trial_matched_pct,
        },
        "breakdown": {
            "ma_bull": s_ma_bull,
            "slope_10": s_slope_10,
            "bias_5": s_bias_5,
            "up_days": s_up_days,
            "ret_10": s_ret_10,
            "amp_10": s_amp_10,
            "upper_shadow": s_upper,
            "vol_stack": s_vol_stack,
            "ud_vol": s_ud_vol,
            "turn_5": s_turn_5,
            "pos_40": s_pos_40,
            "trial_washout": s_trial,
        },
    }


def evaluate_stock(
    bars: pd.DataFrame,
    *,
    code: str,
    name: str = "",
    is_st: bool | None = None,
    list_days: int | None = None,
    list_date: str | None = None,
    circ_mv: float | None = None,
    as_of_date: str | None = None,
    config: SlowClimbConfig = DEFAULT_CONFIG,
) -> dict[str, Any]:
    """单只股票完整评估入口：预计算（截取40日有效K线） -> 硬性过滤 -> 四维评分 -> 输出标准结构。"""
    pure_code = normalize_code(code)
    df = precompute_indicators(bars, as_of_date=as_of_date, max_bars=config.fetch_bars)
    passed, reason = check_hard_filters(
        df,
        code=pure_code,
        name=name,
        is_st=is_st,
        list_days=list_days,
        list_date=list_date,
        circ_mv=circ_mv,
        as_of_date=as_of_date,
        config=config,
    )
    if not passed:
        return {
            "passed": False,
            "reject_reason": reason,
            "code": pure_code,
            "name": name,
        }

    scored = score_stock(df, config=config)
    metrics = scored["metrics"]
    mv_val = round(float(circ_mv), 2) if circ_mv is not None and pd.notna(circ_mv) else None

    row = {
        "代码": pure_code,
        "名称": name,
        "评级": scored["grade"],
        "总分": scored["total_score"],
        "均线分": scored["ma_score"],
        "K线分": scored["kline_score"],
        "量价分": scored["vol_score"],
        "位置分": scored["pos_score"],
        "扣分": scored["penalty"],
        "最新价": metrics["close"],
        "5日乖离%": metrics["bias_5_pct"],
        "10日涨幅%": metrics["ret_10_pct"],
        "5日均换手%": metrics["avg_turn_5_pct"],
        "流通市值(亿)": mv_val,
    }

    return {
        "passed": True,
        "reject_reason": None,
        "code": pure_code,
        "name": name,
        "date": str(df["date"].iloc[-1]),
        "list_date": list_date,
        "board": classify_board(pure_code),
        "row": row,
        **scored,
    }


def evaluate_universe(
    universe_items: list[dict[str, Any]],
    *,
    as_of_date: str | None = None,
    config: SlowClimbConfig = DEFAULT_CONFIG,
) -> dict[str, Any]:
    """批量评估股票池，返回排序后的榜单及过滤漏斗诊断统计。"""
    rejection_counts: dict[str, int] = {}
    passed_items: list[dict[str, Any]] = []
    below_min_score_count = 0

    for item in universe_items:
        res = evaluate_stock(
            item["bars"],
            code=item["code"],
            name=item.get("name", ""),
            is_st=item.get("is_st"),
            list_days=item.get("list_days"),
            list_date=item.get("list_date"),
            circ_mv=item.get("circ_mv"),
            as_of_date=as_of_date,
            config=config,
        )
        if not res["passed"]:
            key = str(res["reject_reason"] or "unknown")
            rejection_counts[key] = rejection_counts.get(key, 0) + 1
            continue

        if _r9(res["total_score"]) < config.min_output_score:
            below_min_score_count += 1
            continue

        passed_items.append(res)

    passed_items.sort(
        key=lambda x: (
            -x["total_score"],
            x["penalty"],
            -x["ma_score"],
            x["metrics"]["bias_5_pct"],
            x["code"],
        )
    )

    grade_counts = {"S级": 0, "A级": 0, "B级": 0, "C级": 0}
    for item in passed_items:
        g = item["grade"]
        grade_counts[g] = grade_counts.get(g, 0) + 1

    return {
        "as_of_date": as_of_date or (passed_items[0]["date"] if passed_items else ""),
        "total_evaluated": len(universe_items),
        "hard_filter_passed": len(passed_items) + below_min_score_count,
        "below_min_score": below_min_score_count,
        "selected_count": len(passed_items),
        "grade_counts": grade_counts,
        "rejection_counts": rejection_counts,
        "candidates": passed_items,
    }
