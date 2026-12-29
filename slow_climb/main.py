#!/usr/bin/env python3
"""“5/10日线温和慢牛爬坡”量化选股与评分系统主调度入口。

示例用法：
  python3 -m slow_climb.main
  python3 -m slow_climb.main --date 2026-12-25 --top 20
  python3 -m slow_climb.main --include-bse --min-score 65
  python3 -m slow_climb.main --local-only --json-stdout
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from slow_climb.config import SlowClimbConfig
from slow_climb.data_fetcher import MarketDataCache, ROOT_DIR, prepare_market_dataset
from slow_climb.exporter import export_reports, format_console_table
from slow_climb.scorer import evaluate_universe

DEFAULT_OUTPUT_DIR = ROOT_DIR / "output" / "slow_climb"


def run_pipeline(
    *,
    as_of_date: str | None = None,
    codes: list[str] | None = None,
    config: SlowClimbConfig | None = None,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
    workers: int = 8,
    refresh: bool = False,
    local_only: bool = False,
    full_cache: bool = False,
    quiet: bool = False,
) -> dict[str, Any]:
    """执行完整选股流水线：拉取/缓存 -> 硬性过滤 -> 四维评分 -> 导出 CSV/Excel/JSON。"""
    cfg = config or SlowClimbConfig()
    cache = MarketDataCache()

    def on_progress(done: int, total: int, last_code: str) -> None:
        if not quiet:
            print(f"\r[数据同步] {done}/{total} ({done * 100 // max(1, total)}%) · 最新完成 {last_code}", end="", flush=True)

    dataset = prepare_market_dataset(
        as_of_date=as_of_date,
        codes=codes,
        config=cfg,
        cache=cache,
        workers=workers,
        refresh=refresh,
        local_only=local_only,
        pre_filter_snapshot=not full_cache,
        progress_callback=None if quiet else on_progress,
    )
    if not quiet and dataset["sync_stats"].get("fetched_ok", 0) > 0:
        print()

    evaluation = evaluate_universe(
        dataset["universe_items"],
        as_of_date=dataset["as_of_date"],
        config=cfg,
    )

    # 合并快照前置过滤与K线级硬过滤剔除原因，保证漏斗全口径闭合
    merged_rejections = dict(dataset["pre_filtered_rejections"])
    for reason, count in evaluation["rejection_counts"].items():
        merged_rejections[reason] = merged_rejections.get(reason, 0) + count
    evaluation["rejection_counts"] = merged_rejections
    evaluation["total_evaluated"] = dataset["total_universe_count"]

    files = export_reports(
        evaluation,
        output_dir=output_dir,
        total_universe_count=dataset["total_universe_count"],
        sync_stats=dataset["sync_stats"],
        config_dict=cfg.to_dict(),
    )

    return {
        "as_of_date": evaluation["as_of_date"],
        "summary": {
            "as_of_date": evaluation["as_of_date"],
            "total_universe_count": dataset["total_universe_count"],
            "hard_filter_passed": evaluation["hard_filter_passed"],
            "below_min_score": evaluation["below_min_score"],
            "selected_count": evaluation["selected_count"],
            "grade_counts": evaluation["grade_counts"],
            "rejection_counts": evaluation["rejection_counts"],
        },
        "sync_stats": dataset["sync_stats"],
        "files": files,
        "config": cfg.to_dict(),
        "candidates": evaluation["candidates"],
    }


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="A股“5/10日线温和慢牛爬坡”量化选股与评分系统")
    parser.add_argument("--date", help="评分截止交易日 YYYY-MM-DD（默认自动识别最新交易日）")
    parser.add_argument("--codes", help="可选：仅评估逗号分隔的股票代码列表，如 600519,000001")
    parser.add_argument("--include-chinext", action="store_true", help="将创业板标的纳入选股池（默认仅沪深主板）")
    parser.add_argument("--include-star", action="store_true", help="将科创板标的纳入选股池（默认仅沪深主板）")
    parser.add_argument("--include-bse", action="store_true", help="将北交所标的纳入选股池（默认不含）")
    parser.add_argument("--min-circ-mv", type=float, default=30.0, help="流通市值下限（亿元，默认 30）")
    parser.add_argument("--max-circ-mv", type=float, default=300.0, help="流通市值上限（亿元，默认 300）")
    parser.add_argument("--min-score", type=float, default=65.0, help="最低输出总分（默认 65，<65 不输出）")
    parser.add_argument("--top", type=int, default=20, help="控制台打印前 Top N（默认 20）")
    parser.add_argument("--workers", type=int, default=8, help="并发拉取线程数（默认 8）")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR, help="CSV/Excel 输出目录")
    parser.add_argument("--refresh", action="store_true", help="强制忽略当日断点重新拉取K线")
    parser.add_argument("--local-only", action="store_true", help="仅使用本地 SQLite 缓存，不发起网络请求")
    parser.add_argument("--full-cache", action="store_true", help="不跳过快照预筛，全量缓存所有A股日线")
    parser.add_argument("--json-stdout", action="store_true", help="向 stdout 输出机器可读 JSON（供 Web API 调用）")
    return parser


def main() -> None:
    args = build_arg_parser().parse_args()
    cfg = SlowClimbConfig.from_overrides(
        {
            "include_chinext": args.include_chinext,
            "include_star": args.include_star,
            "include_bse": args.include_bse,
            "min_circ_mv": args.min_circ_mv,
            "max_circ_mv": args.max_circ_mv,
            "min_output_score": args.min_score,
            "console_top_n": args.top,
        }
    )
    codes = [c.strip() for c in args.codes.split(",") if c.strip()] if args.codes else None

    result = run_pipeline(
        as_of_date=args.date,
        codes=codes,
        config=cfg,
        output_dir=args.output_dir,
        workers=args.workers,
        refresh=args.refresh,
        local_only=args.local_only,
        full_cache=args.full_cache,
        quiet=args.json_stdout,
    )

    if args.json_stdout:
        print(json.dumps(result, ensure_ascii=False))
        return

    summary = result["summary"]
    grades = summary["grade_counts"]
    rows = [item["row"] for item in result["candidates"]]

    print("=" * 108)
    print(
        f"【5/10日线温和慢牛爬坡】量化选股榜单 · 交易日: {result['as_of_date']} "
        f"| 全市场标的池: {summary['total_universe_count']} "
        f"| 硬过滤通过: {summary['hard_filter_passed']} "
        f"| 上榜(>={cfg.min_output_score:g}分): {summary['selected_count']} "
        f"(S级:{grades.get('S级', 0)} A级:{grades.get('A级', 0)} B级:{grades.get('B级', 0)})"
    )
    print("=" * 108)
    print(format_console_table(rows, top_n=cfg.console_top_n, min_score=cfg.min_output_score))
    print("-" * 108)
    print(f"CSV 导出路径  : {result['files']['csv']}")
    print(f"Excel 导出路径: {result['files']['xlsx']}")
    print(f"JSON 快照路径 : {result['files']['json']}")


if __name__ == "__main__":
    main()
