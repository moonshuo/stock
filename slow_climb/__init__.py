"""A股“5/10日线温和慢牛爬坡”量化选股与评分系统。"""

from .config import DEFAULT_CONFIG, SlowClimbConfig
from .scorer import (
    OUTPUT_COLUMNS,
    assign_grade,
    check_hard_filters,
    classify_board,
    evaluate_stock,
    evaluate_universe,
    is_eligible_universe_code,
    precompute_indicators,
    score_stock,
)

__all__ = [
    "DEFAULT_CONFIG",
    "OUTPUT_COLUMNS",
    "SlowClimbConfig",
    "assign_grade",
    "check_hard_filters",
    "classify_board",
    "evaluate_stock",
    "evaluate_universe",
    "is_eligible_universe_code",
    "precompute_indicators",
    "score_stock",
]
