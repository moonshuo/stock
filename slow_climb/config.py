"""集中存放“5/10日线温和慢牛爬坡”策略的所有阈值、时间窗口与评分权重。"""
from __future__ import annotations

from dataclasses import asdict, dataclass, fields
from typing import Any


@dataclass(frozen=True)
class SlowClimbConfig:
    """“5/10日线温和慢牛爬坡”选股与评分系统配置。"""

    # === 数据拉取与标的池范围 ===
    include_chinext: bool = False      # 是否包含创业板标的（默认仅沪深主板）
    include_star: bool = False         # 是否包含科创板标的（默认仅沪深主板）
    include_bse: bool = False          # 是否包含北交所标的（默认不含）
    fetch_calendar_days: int = 65      # 接口按自然日往前推 65 天拉取
    fetch_bars: int = 40               # 截取最后 40 条有效交易日数据
    min_list_days: int = 120           # 最低上市天数（基于股票基础信息表中的上市日期判断是否满 120 天）
    min_indicator_bars: int = 21       # 计算 MA20 斜率与 10 日 MA10 支撑所需的技术最低K线数（不用于次新判断）

    # === 第一阶段：前置硬性过滤（一票否决） ===
    exclude_st: bool = True            # 剔除 ST / *ST / 退市整理股
    min_circ_mv: float = 30.0          # 流通市值下限（亿元）
    max_circ_mv: float = 300.0         # 流通市值上限（亿元）

    min_bias_5_filter: float = 0.0     # 5日线乖离率下限（比例，0%）
    max_bias_5_filter: float = 0.045   # 5日线乖离率上限（比例，4.5%）

    limit_up_lookback_days: int = 10   # 涨停统计回看交易日数
    max_limit_up_count_10d: int = 1    # 近10日允许的最大涨停次数
    main_board_limit_up_pct: float = 9.5   # 主板涨停判定涨幅阈值（%）
    dual_innov_limit_up_pct: float = 18.0  # 双创（创业板/科创板）涨停判定涨幅阈值（%）
    bse_limit_up_pct: float = 28.0         # 北交所涨停判定涨幅阈值（%）

    ma10_support_days: int = 10        # 10日线支撑检验窗口（近10个交易日）
    ma10_support_tolerance: float = 0.99   # 10日线支撑容错系数（允许1%毛刺）
    ma10_support_max_breaks: int = 2   # 近10个交易日允许跌破 MA10*0.99 的最大次数

    # === 第二阶段：维度一 均线趋势与贴合度（30分） ===
    ma_full_bull_score: int = 10       # MA5 > MA10 > MA20 > MA30 且 MA20 向上
    ma_partial_bull_score: int = 6     # 仅满足 MA5 > MA10 > MA20

    slope_10_lookback: int = 5         # 10日线爬坡斜率回看交易日数
    slope_10_best_min: float = 1.5     # 最优斜率下限（%）
    slope_10_best_max: float = 4.5     # 最优斜率上限（%）
    slope_10_best_score: int = 10
    slope_10_mid_low_min: float = 0.8  # 次优缓坡下限（%）
    slope_10_mid_high_max: float = 6.5 # 次优陡坡上限（%）
    slope_10_mid_score: int = 6
    slope_10_other_score: int = 2

    bias_5_best_max: float = 2.0       # 5日乖离最优上限（%）
    bias_5_best_score: int = 10
    bias_5_mid_max: float = 3.5        # 5日乖离次优上限（%）
    bias_5_mid_score: int = 6
    bias_5_low_max: float = 4.5        # 5日乖离及格上限（%）
    bias_5_low_score: int = 2

    # === 第二阶段：维度二 K线控盘与小阳推升形态（30分） ===
    up_days_window: int = 10           # 阳线占比统计窗口
    up_days_high_min: int = 7
    up_days_high_score: int = 10
    up_days_mid_count: int = 6
    up_days_mid_score: int = 7
    up_days_low_count: int = 5
    up_days_low_score: int = 4

    ret_10_lookback: int = 10          # 近10日累计涨幅回看跨度 (close_t / close_{t-10} - 1)
    ret_10_best_min: float = 6.0
    ret_10_best_max: float = 18.0
    ret_10_best_score: int = 5
    ret_10_mid_low_min: float = 3.0
    ret_10_mid_high_max: float = 25.0
    ret_10_mid_score: int = 2

    amp_10_window: int = 10            # 近10日日均振幅窗口
    amp_10_best_max: float = 4.5
    amp_10_best_score: int = 5
    amp_10_mid_max: float = 6.0
    amp_10_mid_score: int = 2

    upper_shadow_window: int = 5       # 近5日平均上影线窗口
    upper_shadow_best_max: float = 1.2
    upper_shadow_best_score: int = 10
    upper_shadow_mid_max: float = 2.2
    upper_shadow_mid_score: int = 5

    # === 第二阶段：维度三 量价结构与温和堆量（25分） ===
    vol_stack_best_min: float = 1.05   # VMA5 / VMA10 最优区间下限
    vol_stack_best_max: float = 1.80   # VMA5 / VMA10 最优区间上限
    vol_stack_best_score: int = 10
    vol_stack_mid_low_min: float = 0.95
    vol_stack_mid_high_max: float = 2.20
    vol_stack_mid_score: int = 5

    ud_vol_window: int = 10            # 阳放阴缩统计窗口
    ud_ratio_best_min: float = 1.30
    ud_ratio_best_score: int = 10
    ud_ratio_mid_min: float = 1.00
    ud_ratio_mid_score: int = 6
    ud_no_down_days_score: int = 10    # 近10日无下跌日直接满分

    turn_5_window: int = 5             # 近5日日均换手率窗口
    turn_5_best_min: float = 2.0
    turn_5_best_max: float = 6.5
    turn_5_best_score: int = 5
    turn_5_mid_low_min: float = 1.0
    turn_5_mid_high_max: float = 9.0
    turn_5_mid_score: int = 2

    # === 第二阶段：维度四 筹码位置与启动前兆（15分） ===
    pos_40_window: int = 40            # 近40个交易日价格分位窗口（约近2个月箱体）
    pos_40_best_min: float = 0.35      # 近2个月箱体中上沿准备突破下限
    pos_40_best_max: float = 0.85      # 近2个月箱体中上沿准备突破上限
    pos_40_best_score: int = 8
    pos_40_other_score: int = 3        # < 0.35 或 > 0.85 得 3 分

    trial_window_start: int = 35       # 试盘观察起点：过去第35个交易日（含）
    trial_window_end: int = 11         # 试盘观察终点：过去第11个交易日（含）
    trial_min_pct_chg: float = 7.0     # 主力试盘单日涨幅阈值（%）
    trial_pullback_end_offset: int = 3 # 回调观察截止至 t-3（含）
    trial_min_pullback_ratio: float = 0.02  # 试盘后期间最低收盘价较试盘日收盘回落比例 >= 2%
    trial_bonus_score: int = 7

    # === 第三阶段：风险扣分项 ===
    vol_stag_vol_mult: float = 2.2     # 放量滞涨：最新成交量 > VMA5 * 2.2
    vol_stag_upper_ratio: float = 0.03 # 放量滞涨：长上影线占比 > 3%
    vol_stag_penalty: int = 15

    bad_bear_window: int = 3           # 近期破坏性阴线观察窗口（近3个交易日）
    bad_bear_body_ratio: float = 0.03  # 实体跌幅 (open - close) / open > 3%
    bad_bear_penalty: int = 10

    # === 第四阶段：评级与输出 ===
    grade_s_min: float = 85.0
    grade_a_min: float = 75.0
    grade_b_min: float = 65.0
    min_output_score: float = 65.0     # 默认仅输出 >= 65 分标的
    console_top_n: int = 20            # 控制台打印前 Top 20

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_overrides(cls, overrides: dict[str, Any] | None = None) -> "SlowClimbConfig":
        if not overrides:
            return cls()
        valid_fields = {f.name: f.type for f in fields(cls)}
        cleaned: dict[str, Any] = {}
        for key, value in overrides.items():
            if key not in valid_fields or value is None:
                continue
            field_type = valid_fields[key]
            if field_type == "bool":
                cleaned[key] = bool(value) if not isinstance(value, str) else value.lower() in {"1", "true", "yes"}
            elif field_type == "int":
                cleaned[key] = int(value)
            elif field_type == "float":
                cleaned[key] = float(value)
            else:
                cleaned[key] = value
        return cls(**cleaned)


DEFAULT_CONFIG = SlowClimbConfig()
