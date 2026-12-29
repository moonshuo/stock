"""报表输出模块：控制台对齐打印 Top 20、导出 UTF-8-SIG CSV、原生 OOXML Excel (.xlsx) 及 JSON 快照。

内置零外部依赖的标准 OpenXML (.xlsx) 生成器，无需额外安装 openpyxl / xlsxwriter，
同时保证 Microsoft Excel / WPS / Numbers / pandas.read_excel 均可无损打开。
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import unicodedata
import zipfile
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from .scorer import OUTPUT_COLUMNS


def _display_width(text: str) -> int:
    width = 0
    for ch in text:
        width += 2 if unicodedata.east_asian_width(ch) in {"W", "F"} else 1
    return width


def _pad_cell(text: str, target_width: int, align: str = "right") -> str:
    pad = max(0, target_width - _display_width(text))
    if align == "left":
        return text + (" " * pad)
    return (" " * pad) + text


def _format_cell_value(col: str, val: Any) -> str:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return "-"
    if col in {"最新价", "5日乖离%", "10日涨幅%", "5日均换手%", "流通市值(亿)"}:
        return f"{float(val):.2f}"
    return str(val)


def format_console_table(rows: list[dict[str, Any]], *, top_n: int = 20, min_score: float = 65.0) -> str:
    """格式化控制台 Top N 排行榜表格（自动适配中英文宽窄字符对齐）。"""
    subset = rows[:top_n]
    if not subset:
        return f"当前筛选条件下暂无达到输出分数线（>={min_score:g}分）的标的。"

    headers = ("排名", *OUTPUT_COLUMNS)
    left_aligned = {"代码", "名称", "评级"}

    str_matrix: list[list[str]] = []
    for idx, row in enumerate(subset, start=1):
        line = [str(idx)]
        for col in OUTPUT_COLUMNS:
            line.append(_format_cell_value(col, row.get(col)))
        str_matrix.append(line)

    col_widths = []
    for col_idx, header in enumerate(headers):
        max_w = _display_width(header)
        for line in str_matrix:
            max_w = max(max_w, _display_width(line[col_idx]))
        col_widths.append(max_w + 1)

    header_line = " | ".join(
        _pad_cell(h, col_widths[i], "left" if h in left_aligned else "right")
        for i, h in enumerate(headers)
    )
    sep_line = "-+-".join("-" * w for w in col_widths)

    body_lines = [
        " | ".join(
            _pad_cell(cell, col_widths[i], "left" if headers[i] in left_aligned else "right")
            for i, cell in enumerate(line)
        )
        for line in str_matrix
    ]
    return "\n".join([header_line, sep_line, *body_lines])


def export_csv(rows: list[dict[str, Any]], output_path: Path) -> Path:
    """导出带 BOM 的 UTF-8 CSV 文件，确保 Excel 双击直接打开中文不乱码。"""
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(OUTPUT_COLUMNS), extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            cleaned = {}
            for col in OUTPUT_COLUMNS:
                val = row.get(col)
                if isinstance(val, float) and math.isnan(val):
                    val = ""
                cleaned[col] = val if val is not None else ""
            writer.writerow(cleaned)
    return output_path


def _excel_col_letter(col_idx_1based: int) -> str:
    letters = []
    n = col_idx_1based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters.append(chr(65 + rem))
    return "".join(reversed(letters))


def _build_worksheet_xml(headers: list[str], rows: list[list[Any]]) -> str:
    """构建标准 OpenXML worksheet（含首行冻结、自动列宽、表头加粗底色与数值/文本精确分型）。"""
    col_xml_parts = []
    for c_idx, h in enumerate(headers, start=1):
        max_w = _display_width(str(h))
        for r in rows[:200]:
            val = r[c_idx - 1] if c_idx - 1 < len(r) else ""
            txt = f"{val:.2f}" if isinstance(val, float) and math.isfinite(val) else str(val or "")
            max_w = max(max_w, _display_width(txt))
        width = min(36, max(9, max_w + 3))
        col_xml_parts.append(f'<col min="{c_idx}" max="{c_idx}" width="{width}" customWidth="1"/>')

    cols_block = f"<cols>{''.join(col_xml_parts)}</cols>" if col_xml_parts else ""

    sheet_rows: list[str] = []
    # Header row (style s="1")
    h_cells = []
    for c_idx, h in enumerate(headers, start=1):
        ref = f"{_excel_col_letter(c_idx)}1"
        h_cells.append(f'<c r="{ref}" s="1" t="inlineStr"><is><t>{escape(str(h))}</t></is></c>')
    sheet_rows.append(f'<row r="1" ht="22" customHeight="1">{"".join(h_cells)}</row>')

    # Data rows
    for r_idx, row_vals in enumerate(rows, start=2):
        cells = []
        for c_idx, val in enumerate(row_vals, start=1):
            ref = f"{_excel_col_letter(c_idx)}{r_idx}"
            if val is None or val == "" or (isinstance(val, float) and not math.isfinite(val)):
                continue
            # 代码列强制保存为字符串以保留前导 0（如 000001）
            if headers[c_idx - 1] == "代码" or isinstance(val, str) or isinstance(val, bool):
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(val))}</t></is></c>')
            elif isinstance(val, int):
                cells.append(f'<c r="{ref}" s="2"><v>{val}</v></c>')
            elif isinstance(val, float):
                cells.append(f'<c r="{ref}" s="3"><v>{val}</v></c>')
            else:
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(val))}</t></is></c>')
        sheet_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

    last_col = _excel_col_letter(max(1, len(headers)))
    last_row = max(1, len(rows) + 1)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<dimension ref="A1:{last_col}{last_row}"/>'
        '<sheetViews><sheetView tabSelected="1" workbookViewId="0">'
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        "</sheetView></sheetViews>"
        '<sheetFormatPr defaultRowHeight="18"/>'
        f"{cols_block}"
        f"<sheetData>{''.join(sheet_rows)}</sheetData>"
        f'<autoFilter ref="A1:{last_col}{last_row}"/>'
        "</worksheet>"
    )


def export_excel(
    rows: list[dict[str, Any]],
    output_path: Path,
    *,
    summary: dict[str, Any] | None = None,
) -> Path:
    """导出标准双工作表 Excel (.xlsx)：Sheet1 为选股评分榜，Sheet2 为过滤漏斗统计。"""
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    headers_1 = list(OUTPUT_COLUMNS)
    data_1 = [[row.get(col) for col in headers_1] for row in rows]
    sheet1_xml = _build_worksheet_xml(headers_1, data_1)

    headers_2 = ["统计项", "数值"]
    data_2: list[list[Any]] = []
    if summary:
        data_2.extend(
            [
                ["评分交易日", summary.get("as_of_date", "")],
                ["全市场标的池总数", summary.get("total_universe_count", 0)],
                ["通过前置硬性过滤数", summary.get("hard_filter_passed", 0)],
                ["低于输出分数线剔除数", summary.get("below_min_score", 0)],
                ["最终上榜标的数", summary.get("selected_count", 0)],
                ["S级 (>=85分)", (summary.get("grade_counts") or {}).get("S级", 0)],
                ["A级 (75~84分)", (summary.get("grade_counts") or {}).get("A级", 0)],
                ["B级 (65~74分)", (summary.get("grade_counts") or {}).get("B级", 0)],
            ]
        )
        for reason, cnt in sorted((summary.get("rejection_counts") or {}).items(), key=lambda x: -x[1]):
            data_2.append([f"硬过滤剔除: {reason}", cnt])
    sheet2_xml = _build_worksheet_xml(headers_2, data_2)

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/worksheets/sheet2.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        "</Types>"
    )

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        '<sheet name="慢牛爬坡评分榜" sheetId="1" r:id="rId1"/>'
        '<sheet name="筛选漏斗统计" sheetId="2" r:id="rId2"/>'
        "</sheets>"
        "</workbook>"
    )

    workbook_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet2.xml"/>'
        '<Relationship Id="rId3" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
        'Target="styles.xml"/>'
        "</Relationships>"
    )

    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>'
        "<fonts count=\"2\">"
        '<font><sz val="11"/><name val="PingFang SC"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="PingFang SC"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="4">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
        '<alignment horizontal="center" vertical="center"/></xf>'
        '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )

    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        zf.writestr("xl/styles.xml", styles_xml)
        zf.writestr("xl/worksheets/sheet1.xml", sheet1_xml)
        zf.writestr("xl/worksheets/sheet2.xml", sheet2_xml)

    return output_path


def export_reports(
    evaluation: dict[str, Any],
    *,
    output_dir: Path,
    total_universe_count: int | None = None,
    sync_stats: dict[str, Any] | None = None,
    config_dict: dict[str, Any] | None = None,
) -> dict[str, str]:
    """统一导出 CSV、Excel 与 JSON 快照文件（命名格式 slow_climb_YYYYMMDD.*）。"""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    as_of_date = str(evaluation.get("as_of_date") or dt.date.today().isoformat())
    compact_date = as_of_date.replace("-", "")

    rows = [item["row"] for item in evaluation.get("candidates", [])]
    summary = {
        "as_of_date": as_of_date,
        "total_universe_count": total_universe_count or evaluation.get("total_evaluated", 0),
        "hard_filter_passed": evaluation.get("hard_filter_passed", 0),
        "below_min_score": evaluation.get("below_min_score", 0),
        "selected_count": evaluation.get("selected_count", 0),
        "grade_counts": evaluation.get("grade_counts", {}),
        "rejection_counts": evaluation.get("rejection_counts", {}),
    }

    csv_path = export_csv(rows, output_dir / f"slow_climb_{compact_date}.csv")
    xlsx_path = export_excel(rows, output_dir / f"slow_climb_{compact_date}.xlsx", summary=summary)

    json_path = output_dir / f"slow_climb_{compact_date}.json"
    snapshot_payload = {
        "strategy": "5/10日线温和慢牛爬坡",
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "as_of_date": as_of_date,
        "summary": summary,
        "sync_stats": sync_stats or {},
        "config": config_dict or {},
        "candidates": evaluation.get("candidates", []),
    }
    tmp_json = json_path.with_suffix(".json.tmp")
    tmp_json.write_text(json.dumps(snapshot_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp_json.replace(json_path)

    return {
        "csv": str(csv_path),
        "xlsx": str(xlsx_path),
        "json": str(json_path),
    }
