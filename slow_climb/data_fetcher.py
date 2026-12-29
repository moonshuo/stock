"""免 Token 多源前复权日线抓取与本地 SQLite 断点续传缓存模块。

数据源优先级与自动降级链路：
1. 全市场股票基础信息表（代码、名称、上市日期 `list_date`）与截面快照（流通市值、换手率、成交状态）：
   - 官方基础信息表：上海证券交易所官方列表 JSON + 深圳证券交易所官方 A 股列表 XLSX（+ 北交所官方列表，共 2~3 次请求即可权威获取全市场 5200+ 只股票精确上市日期，永久缓存于 SQLite）
   - 截面行情批量源：腾讯财经 `qt.gtimg.cn`（60只/批并发，2秒拉齐 5200+ 只股票流通市值、换手率、成交量与快照时间），备源东方财富 `clist/get` 与新浪财经 `Market_Center`
2. 个股前复权（QFQ）日K线（按自然日往前推 65 天拉取，剔除历史停牌空行后截取最后 40 条有效交易日数据）：
   - 主源A：腾讯财经 `newfqkline/get`（前复权 OHLCV + 内置换手率与成交额，搜狐财经 `hisHq` 兜底补齐）
   - 主源B：同花顺 `d.10jqka.com.cn/v6/line/{prefix}_{code}/01/{year}.js`（前复权年度日线，含换手率与成交额）
   - 备源C：东方财富 `stock/kline/get` (`klt=101&fqt=1&beg=YYYYMMDD&end=YYYYMMDD`)

时间序列与盘中对齐原则：
- 当未显式指定 `--date` 且当前处于 A 股盘中未收盘时段（北京时间交易日 15:05 前），默认对齐至**最近一个已完整收盘的交易日**，避免将早盘半天残缺成交量/换手率混入日线均量模型，也避免不同数据源盘中日线落地时间差造成伪停牌误判。
"""
from __future__ import annotations

import datetime as dt
import io
import json
import math
import random
import socket
import sqlite3
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Callable

import pandas as pd

from .config import DEFAULT_CONFIG, SlowClimbConfig
from .scorer import (
    classify_board,
    compute_list_days,
    is_eligible_universe_code,
    is_st_name,
    limit_up_threshold_pct,
    normalize_code,
)

ROOT_DIR = Path(__file__).resolve().parents[1]
DEFAULT_CACHE_DB = ROOT_DIR / "data" / "slow_climb_cache" / "market_cache.sqlite"
STOCK_NAME_MAP_PATH = ROOT_DIR / "data" / "stock_name_map.json"
CN_TZ = dt.timezone(dt.timedelta(hours=8))

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)


def _clean_float(val: Any) -> float | None:
    if val is None or val == "" or val == "-":
        return None
    try:
        num = float(val)
        return num if math.isfinite(num) else None
    except (TypeError, ValueError):
        return None


def _http_get_bytes(
    url: str,
    *,
    referer: str,
    timeout: float = 12.0,
    retries: int = 2,
    data: bytes | None = None,
) -> bytes:
    headers = {
        "User-Agent": USER_AGENT,
        "Referer": referer,
        "Accept": "*/*",
    }
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, data=data, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            reason = getattr(exc, "reason", None)
            if isinstance(exc, socket.gaierror) or isinstance(reason, socket.gaierror):
                break
            if attempt < retries:
                time.sleep(0.25 * (attempt + 1) + random.uniform(0.05, 0.2))
    raise RuntimeError(f"HTTP 请求失败 ({url[:90]}): {last_err}") from last_err


def _http_get(
    url: str,
    *,
    referer: str,
    timeout: float = 10.0,
    encoding: str = "utf-8",
    retries: int = 2,
) -> str:
    raw = _http_get_bytes(url, referer=referer, timeout=timeout, retries=retries)
    return raw.decode(encoding, errors="replace")


def _tencent_symbol(code: str) -> str:
    if code.startswith(("6", "900")):
        return f"sh{code}"
    if code.startswith(("4", "8", "92")):
        return f"bj{code}"
    return f"sz{code}"


def _eastmoney_secid(code: str) -> str:
    return f"1.{code}" if code.startswith(("6", "900")) else f"0.{code}"


def _ths_prefix(code: str) -> str:
    if code.startswith(("4", "8", "92")):
        return "bj"
    return "hs"


def _parse_list_date(raw: Any) -> str | None:
    digits = "".join(ch for ch in str(raw or "") if ch.isdigit())
    if len(digits) == 8 and "19900101" <= digits <= "21001231":
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return None


def _normalize_tencent_volume_shares(
    raw_vol: float | None,
    *,
    code: str,
    close: float | None,
    amount: float | None,
) -> float:
    """将腾讯行情成交量统一换算为股。

    腾讯接口中主板/创业板通常以“手”(100股)返回，而科创板(688/689)常以“股”返回。
    当成交额与收盘价均有效时，按 `amount / close` 比较 `raw_vol` 与 `raw_vol * 100`
    的比值偏差自动判定单位，避免硬编码误判导致 100 倍成交量误差。
    """
    if raw_vol is None or not math.isfinite(raw_vol) or raw_vol <= 0:
        return 0.0
    if (
        amount is not None
        and close is not None
        and math.isfinite(amount)
        and math.isfinite(close)
        and amount > 0
        and close > 0
    ):
        expected_shares = amount / close
        err_shares = abs(math.log(raw_vol / expected_shares))
        err_lots = abs(math.log((raw_vol * 100.0) / expected_shares))
        return raw_vol if err_shares < err_lots else raw_vol * 100.0
    return raw_vol if classify_board(code) == "star" else raw_vol * 100.0


def _is_post_close_cn(iso_ts: str | None, target_date: str) -> bool:
    """判断断点时间戳（换算至北京时间）是否不早于目标交易日 15:05 收盘线。"""
    if not iso_ts:
        return False
    try:
        parsed = dt.datetime.fromisoformat(str(iso_ts).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        cn_dt = parsed.astimezone(CN_TZ)
        if cn_dt.strftime("%Y-%m-%d") > target_date:
            return True
        return cn_dt.strftime("%Y-%m-%d") == target_date and (cn_dt.hour, cn_dt.minute) >= (15, 5)
    except ValueError:
        return False


def _slice_effective_trading_bars(
    bars: list[dict[str, Any]],
    *,
    end_date: str,
    max_bars: int = 40,
) -> list[dict[str, Any]]:
    """剔除历史停牌空行（volume <= 0，保留 end_date 当日行以供硬过滤检测停牌），截取最后 max_bars 条有效交易日数据。"""
    if not bars:
        return []
    filtered = [
        b for b in bars
        if (b.get("volume") or 0) > 0 or b["date"] == end_date
    ]
    return filtered[-max_bars:] if max_bars > 0 else filtered


class MarketDataCache:
    """SQLite 本地股票基础信息表、前复权日线与断点续传缓存管理器。"""

    def __init__(self, db_path: Path = DEFAULT_CACHE_DB) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS universe_meta (
                    code TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    is_st INTEGER NOT NULL DEFAULT 0,
                    list_date TEXT,
                    circ_mv REAL,
                    latest_price REAL,
                    latest_pct_chg REAL,
                    latest_volume REAL,
                    latest_turnover REAL,
                    snapshot_date TEXT,
                    source TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS daily_qfq_bars (
                    code TEXT NOT NULL,
                    date TEXT NOT NULL,
                    open REAL NOT NULL,
                    high REAL NOT NULL,
                    low REAL NOT NULL,
                    close REAL NOT NULL,
                    prev_close REAL,
                    volume REAL NOT NULL,
                    amount REAL,
                    pct_chg REAL,
                    turnover REAL,
                    source TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (code, date)
                );

                CREATE INDEX IF NOT EXISTS idx_bars_date ON daily_qfq_bars(date);

                CREATE TABLE IF NOT EXISTS sync_checkpoint (
                    code TEXT NOT NULL,
                    target_date TEXT NOT NULL,
                    bar_count INTEGER NOT NULL,
                    last_bar_date TEXT,
                    source TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (code, target_date)
                );

                -- 幂等修复历史上因腾讯科创板成交量按股返回却误乘 100 导致的虚大记录
                UPDATE daily_qfq_bars
                SET volume = volume / 100.0
                WHERE source LIKE 'tencent%'
                  AND amount > 0 AND close > 0 AND volume > 0
                  AND (volume * close / amount) > 20.0;
                """
            )

    def save_universe_snapshot(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        now = dt.datetime.now(dt.timezone.utc).isoformat()
        payload = [
            (
                r["code"],
                r.get("name", ""),
                1 if r.get("is_st") else 0,
                r.get("list_date"),
                r.get("circ_mv"),
                r.get("latest_price"),
                r.get("latest_pct_chg"),
                r.get("latest_volume"),
                r.get("latest_turnover"),
                r.get("snapshot_date"),
                r.get("source", ""),
                now,
            )
            for r in rows
        ]
        with self._lock, self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO universe_meta (
                    code, name, is_st, list_date, circ_mv,
                    latest_price, latest_pct_chg, latest_volume, latest_turnover,
                    snapshot_date, source, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(code) DO UPDATE SET
                    name = CASE WHEN excluded.name != '' THEN excluded.name ELSE universe_meta.name END,
                    is_st = excluded.is_st,
                    list_date = COALESCE(excluded.list_date, universe_meta.list_date),
                    circ_mv = COALESCE(excluded.circ_mv, universe_meta.circ_mv),
                    latest_price = COALESCE(excluded.latest_price, universe_meta.latest_price),
                    latest_pct_chg = COALESCE(excluded.latest_pct_chg, universe_meta.latest_pct_chg),
                    latest_volume = COALESCE(excluded.latest_volume, universe_meta.latest_volume),
                    latest_turnover = COALESCE(excluded.latest_turnover, universe_meta.latest_turnover),
                    snapshot_date = COALESCE(excluded.snapshot_date, universe_meta.snapshot_date),
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                payload,
            )

    def update_list_dates(self, mapping: dict[str, str]) -> None:
        if not mapping:
            return
        now = dt.datetime.now(dt.timezone.utc).isoformat()
        with self._lock, self._connect() as conn:
            conn.executemany(
                "UPDATE universe_meta SET list_date = ?, updated_at = ? WHERE code = ?",
                [(ld, now, code) for code, ld in mapping.items()],
            )

    def load_universe_snapshot(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            conn.row_factory = sqlite3.Row
            cur = conn.execute("SELECT * FROM universe_meta ORDER BY code")
            return [
                {
                    "code": row["code"],
                    "name": row["name"],
                    "is_st": bool(row["is_st"]),
                    "list_date": row["list_date"],
                    "circ_mv": row["circ_mv"],
                    "latest_price": row["latest_price"],
                    "latest_pct_chg": row["latest_pct_chg"],
                    "latest_volume": row["latest_volume"],
                    "latest_turnover": row["latest_turnover"],
                    "snapshot_date": row["snapshot_date"],
                    "source": row["source"],
                }
                for row in cur.fetchall()
            ]

    def get_synced_codes(self, target_date: str, min_bars: int = 1) -> set[str]:
        with self._connect() as conn:
            cur = conn.execute(
                "SELECT code FROM sync_checkpoint WHERE target_date = ? AND bar_count >= ?",
                (target_date, min_bars),
            )
            return {row[0] for row in cur.fetchall()}

    def get_synced_checkpoint_map(
        self,
        target_date: str,
        min_bars: int = 1,
    ) -> dict[str, tuple[str | None, str | None]]:
        """返回 {code: (last_bar_date, updated_at)}，供调用方校验断点日期与收盘时效。"""
        with self._connect() as conn:
            cur = conn.execute(
                "SELECT code, last_bar_date, updated_at FROM sync_checkpoint WHERE target_date = ? AND bar_count >= ?",
                (target_date, min_bars),
            )
            return {str(row[0]): (row[1], row[2]) for row in cur.fetchall()}

    def get_tail_bars_and_counts(
        self,
        codes: list[str],
        end_date: str,
        calendar_days: int = 65,
    ) -> dict[str, tuple[str, float, int]]:
        """批量查询多只股票截至 `end_date` 的最后有效交易日 `(last_date, last_close, bar_count)`。"""
        if not codes:
            return {}
        try:
            start_bound = (dt.date.fromisoformat(end_date[:10]) - dt.timedelta(days=calendar_days + 15)).isoformat()
        except ValueError:
            start_bound = "1990-01-01"
        out: dict[str, tuple[str, float, int]] = {}
        chunk_size = 500
        with self._connect() as conn:
            for idx in range(0, len(codes), chunk_size):
                batch = codes[idx : idx + chunk_size]
                placeholders = ",".join("?" for _ in batch)
                cur = conn.execute(
                    f"""
                    SELECT code, date, close
                    FROM daily_qfq_bars
                    WHERE code IN ({placeholders})
                      AND date >= ? AND date <= ?
                      AND volume > 0
                    ORDER BY code, date ASC
                    """,
                    [*batch, start_bound, end_date],
                )
                counts: dict[str, int] = {}
                last_info: dict[str, tuple[str, float]] = {}
                for row_code, row_date, row_close in cur.fetchall():
                    c = str(row_code)
                    counts[c] = counts.get(c, 0) + 1
                    last_info[c] = (str(row_date), float(row_close))
                for c, (last_d, last_c) in last_info.items():
                    out[c] = (last_d, last_c, counts[c])
        return out

    def get_stock_tail_bars(self, code: str, end_date: str, limit: int = 5) -> list[dict[str, Any]]:
        with self._connect() as conn:
            conn.row_factory = sqlite3.Row
            cur = conn.execute(
                """
                SELECT date, close, turnover FROM daily_qfq_bars
                WHERE code = ? AND date <= ?
                ORDER BY date DESC LIMIT ?
                """,
                (code, end_date, limit),
            )
            return [dict(r) for r in cur.fetchall()]

    def count_stock_bars(self, code: str, end_date: str, calendar_days: int = 65) -> int:
        try:
            start_bound = (dt.date.fromisoformat(end_date[:10]) - dt.timedelta(days=calendar_days)).isoformat()
        except ValueError:
            start_bound = "1990-01-01"
        with self._connect() as conn:
            cur = conn.execute(
                "SELECT COUNT(*) FROM daily_qfq_bars WHERE code = ? AND date >= ? AND date <= ?",
                (code, start_bound, end_date),
            )
            return int(cur.fetchone()[0])

    def save_stock_bars_batch(
        self,
        items: list[tuple[str, str, list[dict[str, Any]], bool]],
    ) -> None:
        if not items:
            return
        now = dt.datetime.now(dt.timezone.utc).isoformat()
        with self._lock, self._connect() as conn:
            for code, target_date, bars, replace_history in items:
                if replace_history:
                    conn.execute("DELETE FROM daily_qfq_bars WHERE code = ? AND date <= ?", (code, target_date))
                if bars:
                    bar_rows = [
                        (
                            code,
                            b["date"],
                            b["open"],
                            b["high"],
                            b["low"],
                            b["close"],
                            b.get("prev_close"),
                            b["volume"],
                            b.get("amount"),
                            b.get("pct_chg"),
                            b.get("turnover"),
                            b.get("source", ""),
                            now,
                        )
                        for b in bars
                    ]
                    conn.executemany(
                        """
                        INSERT INTO daily_qfq_bars (
                            code, date, open, high, low, close, prev_close,
                            volume, amount, pct_chg, turnover, source, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(code, date) DO UPDATE SET
                            open = excluded.open,
                            high = excluded.high,
                            low = excluded.low,
                            close = excluded.close,
                            prev_close = excluded.prev_close,
                            volume = excluded.volume,
                            amount = COALESCE(excluded.amount, daily_qfq_bars.amount),
                            pct_chg = excluded.pct_chg,
                            turnover = COALESCE(excluded.turnover, daily_qfq_bars.turnover),
                            source = excluded.source,
                            updated_at = excluded.updated_at
                        """,
                        bar_rows,
                    )
                total_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM daily_qfq_bars WHERE code = ? AND date <= ?",
                        (code, target_date),
                    ).fetchone()[0]
                )
                last_date = bars[-1]["date"] if bars else None
                src = bars[-1].get("source", "") if bars else "cached"
                conn.execute(
                    """
                    INSERT INTO sync_checkpoint (code, target_date, bar_count, last_bar_date, source, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(code, target_date) DO UPDATE SET
                        bar_count = excluded.bar_count,
                        last_bar_date = COALESCE(excluded.last_bar_date, sync_checkpoint.last_bar_date),
                        source = excluded.source,
                        updated_at = excluded.updated_at
                    """,
                    (code, target_date, total_count, last_date, src, now),
                )

    def load_bars_for_codes(
        self,
        codes: list[str],
        *,
        as_of_date: str,
        calendar_days: int = 65,
        limit_per_code: int = 40,
    ) -> dict[str, pd.DataFrame]:
        """批量读取多只股票截至 `as_of_date` 的最后 `limit_per_code`（默认 40）条有效交易日K线。"""
        if not codes:
            return {}
        try:
            end_dt = dt.date.fromisoformat(as_of_date[:10])
            start_bound = (end_dt - dt.timedelta(days=calendar_days + 15)).isoformat()
        except ValueError:
            start_bound = "1990-01-01"

        result: dict[str, pd.DataFrame] = {}
        chunk_size = 500
        with self._connect() as conn:
            for idx in range(0, len(codes), chunk_size):
                batch = codes[idx : idx + chunk_size]
                placeholders = ",".join("?" for _ in batch)
                query = f"""
                    SELECT code, date, open, high, low, close, prev_close, volume, amount, pct_chg, turnover
                    FROM daily_qfq_bars
                    WHERE code IN ({placeholders}) AND date >= ? AND date <= ?
                    ORDER BY code, date ASC
                """
                frame = pd.read_sql_query(query, conn, params=[*batch, start_bound, as_of_date])
                if frame.empty:
                    continue
                for stock_code, group in frame.groupby("code", sort=False):
                    eff = group[(group["volume"] > 0) | (group["date"] == as_of_date)]
                    result[str(stock_code)] = eff.tail(limit_per_code).reset_index(drop=True)
        return result

    def latest_cached_trading_date(self) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT MAX(date) FROM daily_qfq_bars").fetchone()
            if row and row[0]:
                return str(row[0])
            row2 = conn.execute("SELECT MAX(snapshot_date) FROM universe_meta").fetchone()
            return str(row2[0]) if row2 and row2[0] else None


# ================= 沪深北交易所官方股票基础信息表（权威上市日期） =================


def _parse_szse_xlsx(raw_bytes: bytes) -> dict[str, dict[str, str]]:
    """解析深交所官方 A 股基础信息表 XLSX（动态匹配表头“A股代码”、“A股简称”、“A股上市日期”）。"""
    out: dict[str, dict[str, str]] = {}
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot.findall("m:si", ns):
                shared.append("".join(t.text or "" for t in si.findall(".//m:t", ns)))
        wroot = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
        rows = wroot.findall(".//m:sheetData/m:row", ns)
        if not rows:
            return out

        def read_row(row_el: ET.Element) -> dict[str, str]:
            cells: dict[str, str] = {}
            for c_el in row_el.findall("m:c", ns):
                col_ref = "".join(ch for ch in c_el.attrib.get("r", "") if ch.isalpha())
                cell_t = c_el.attrib.get("t", "")
                if cell_t == "s":
                    v = c_el.find("m:v", ns)
                    cells[col_ref] = shared[int(v.text)] if v is not None and v.text else ""
                elif cell_t == "inlineStr":
                    cells[col_ref] = "".join(x.text or "" for x in c_el.findall(".//m:t", ns))
                else:
                    v = c_el.find("m:v", ns)
                    cells[col_ref] = v.text if v is not None and v.text else ""
            return cells

        header_map = {val.strip(): col for col, val in read_row(rows[0]).items()}
        code_col = header_map.get("A股代码", "E")
        name_col = header_map.get("A股简称", "F")
        date_col = header_map.get("A股上市日期", "G")

        for r_el in rows[1:]:
            rv = read_row(r_el)
            code = normalize_code(rv.get(code_col))
            ld = _parse_list_date(rv.get(date_col))
            if code and ld:
                out[code] = {"code": code, "name": (rv.get(name_col) or "").strip(), "list_date": ld}
    return out


def fetch_official_exchange_basic_table(include_bse: bool = False) -> dict[str, dict[str, str]]:
    """直连上交所 + 深交所（+ 可选北交所）官方接口，仅需 2 次 HTTP 请求获取全市场股票基础信息表与精确上市日期。"""
    table: dict[str, dict[str, str]] = {}

    # 1. 上海证券交易所（主板 + 科创板，单次 JSON 返回全部 2300+ 只）
    try:
        sse_url = (
            "https://query.sse.com.cn/sseQuery/commonQuery.do?"
            "PlAZA_NEW=1&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L&type=inParams"
            "&CSRC_CODE=&STOCK_CODE=&REG_PROVINCE=&STOCK_TYPE=1,8&COMPANY_STATUS=2,4,5,7,8"
        )
        sse_txt = _http_get(sse_url, referer="https://www.sse.com.cn/", timeout=12.0)
        for item in (json.loads(sse_txt).get("result") or []):
            code = normalize_code(item.get("A_STOCK_CODE"))
            ld = _parse_list_date(item.get("LIST_DATE"))
            name = str(item.get("SEC_NAME_CN") or item.get("COMPANY_ABBR") or "").strip()
            if code and ld and is_eligible_universe_code(code, include_chinext=True, include_star=True, include_bse=include_bse):
                table[code] = {"code": code, "name": name, "list_date": ld}
    except Exception:
        pass

    # 2. 深圳证券交易所（深主板 + 创业板，单次 XLSX 下载全部 2900+ 只）
    try:
        szse_url = "https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1"
        szse_bytes = _http_get_bytes(
            szse_url,
            referer="https://www.szse.cn/market/product/stock/list/index.html",
            timeout=15.0,
        )
        for code, info in _parse_szse_xlsx(szse_bytes).items():
            if is_eligible_universe_code(code, include_chinext=True, include_star=True, include_bse=include_bse):
                table[code] = info
    except Exception:
        pass

    # 3. 北京证券交易所（仅在 include_bse=True 时拉取）
    if include_bse:
        for page in range(0, 20):
            try:
                form = urllib.parse.urlencode({"page": str(page), "typejb": "T", "xxfcbj[]": "2"}).encode()
                raw = _http_get_bytes(
                    "https://www.bse.cn/nqxxController/nqxxCnzq.do",
                    referer="https://www.bse.cn/nqxx/listedcompany.html",
                    timeout=10.0,
                    data=form,
                )
                txt = raw.decode("utf-8", errors="replace")
                l_i, r_i = txt.find("["), txt.rfind("]")
                if l_i < 0 or r_i <= l_i:
                    break
                arr = json.loads(txt[l_i : r_i + 1])
                if not arr:
                    break
                content = arr[0].get("content") or []
                if not content:
                    break
                for item in content:
                    code = normalize_code(item.get("xxzqdm"))
                    ld = _parse_list_date(item.get("fxssrq"))
                    name = str(item.get("xxzqjc") or "").strip()
                    if code and ld:
                        table[code] = {"code": code, "name": name, "list_date": ld}
                if page + 1 >= int(arr[0].get("totalPages") or 1):
                    break
            except Exception:
                break

    return table


def fetch_tencent_batch_quotes(
    codes: list[str],
    *,
    basic_table: dict[str, dict[str, str]],
    include_bse: bool = False,
) -> list[dict[str, Any]]:
    """使用腾讯财经 `qt.gtimg.cn` 并发批量拉取全市场最新价格、涨跌幅、成交量、换手率与流通市值(亿元)。"""
    batches = [codes[i : i + 60] for i in range(0, len(codes), 60)]
    rows: dict[str, dict[str, Any]] = {}

    def fetch_batch(batch_codes: list[str]) -> list[dict[str, Any]]:
        syms = ",".join(_tencent_symbol(c) for c in batch_codes)
        text = _http_get(
            f"https://qt.gtimg.cn/q={syms}",
            referer="https://gu.qq.com/",
            timeout=10.0,
            encoding="gb18030",
        )
        out: list[dict[str, Any]] = []
        for line in text.split(";"):
            if '="' not in line:
                continue
            body = line.split('="', 1)[1].rstrip('"\r\n ')
            f = body.split("~")
            if len(f) < 46:
                continue
            code = normalize_code(f[2])
            if not code or not is_eligible_universe_code(code, include_chinext=True, include_star=True, include_bse=include_bse):
                continue
            base = basic_table.get(code) or {}
            name = str(f[1] or base.get("name") or "").strip()
            stamp = str(f[30] or "")
            snap_date = (
                f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}"
                if len(stamp) >= 8 and stamp[:8].isdigit()
                else None
            )
            vol_raw = _clean_float(f[6])
            latest_price = _clean_float(f[3])
            latest_prev_close = _clean_float(f[4])
            latest_open = _clean_float(f[5])
            latest_high = _clean_float(f[33])
            latest_low = _clean_float(f[34])
            amt_wan = _clean_float(f[37])
            latest_amount = amt_wan * 10000.0 if amt_wan is not None else None
            latest_volume = _normalize_tencent_volume_shares(
                vol_raw,
                code=code,
                close=latest_price,
                amount=latest_amount,
            )
            out.append(
                {
                    "code": code,
                    "name": name,
                    "is_st": is_st_name(name),
                    "list_date": base.get("list_date"),
                    "circ_mv": _clean_float(f[44]),
                    "latest_price": latest_price,
                    "latest_open": latest_open,
                    "latest_high": latest_high,
                    "latest_low": latest_low,
                    "latest_prev_close": latest_prev_close,
                    "latest_pct_chg": _clean_float(f[32]),
                    "latest_volume": latest_volume,
                    "latest_amount": latest_amount,
                    "latest_turnover": _clean_float(f[38]),
                    "snapshot_date": snap_date,
                    "source": "exchange_basic+tencent",
                }
            )
        return out

    with ThreadPoolExecutor(max_workers=10) as pool:
        for batch_res in pool.map(fetch_batch, batches):
            for item in batch_res:
                rows[item["code"]] = item

    if len(rows) < 1000:
        raise RuntimeError(f"腾讯批量行情返回数量不足: {len(rows)}")
    return list(rows.values())


def fetch_eastmoney_universe(include_bse: bool = False) -> list[dict[str, Any]]:
    """备源：东方财富分页获取全A股基础信息表（含 f26 上市日期）与最新截面快照。"""
    fs_parts = ["m:0+t:6", "m:0+t:80", "m:1+t:2", "m:1+t:23"]
    if include_bse:
        fs_parts.append("m:0+t:81+s:2048")

    fs_param = ",".join(fs_parts)
    fields = "f2,f3,f5,f6,f8,f12,f14,f15,f16,f17,f18,f21,f26,f124"
    page_size = 100
    seen: dict[str, dict[str, Any]] = {}
    reported_total = 0

    for page in range(1, 120):
        params = urllib.parse.urlencode(
            {
                "pn": str(page),
                "pz": str(page_size),
                "po": "1",
                "np": "1",
                "ut": "bd1d9ddb04089700cf9c27f6f7426281",
                "fltt": "2",
                "invt": "2",
                "fid": "f12",
                "fs": fs_param,
                "fields": fields,
            }
        )
        url = f"https://push2.eastmoney.com/api/qt/clist/get?{params}"
        text = _http_get(url, referer="https://quote.eastmoney.com/", timeout=8.0, retries=1)
        payload = json.loads(text)
        data = payload.get("data") or {}
        total = int(data.get("total") or 0)
        if total > 0:
            reported_total = total
        diff = data.get("diff") or []
        if not diff:
            break

        added = 0
        for item in diff:
            code = normalize_code(item.get("f12"))
            if not code or not is_eligible_universe_code(code, include_chinext=True, include_star=True, include_bse=include_bse) or code in seen:
                continue
            name = str(item.get("f14") or "").strip()
            vol_lots = _clean_float(item.get("f5"))
            circ_mv_yuan = _clean_float(item.get("f21"))
            ts = item.get("f124")
            snap_date = (
                dt.datetime.fromtimestamp(int(ts), tz=CN_TZ).strftime("%Y-%m-%d")
                if isinstance(ts, (int, float)) and ts > 1_000_000_000
                else None
            )
            seen[code] = {
                "code": code,
                "name": name,
                "is_st": is_st_name(name),
                "list_date": _parse_list_date(item.get("f26")),
                "circ_mv": round(circ_mv_yuan / 1e8, 4) if circ_mv_yuan and circ_mv_yuan > 0 else None,
                "latest_price": _clean_float(item.get("f2")),
                "latest_pct_chg": _clean_float(item.get("f3")),
                "latest_volume": vol_lots * 100.0 if vol_lots is not None else 0.0,
                "latest_turnover": _clean_float(item.get("f8")),
                "snapshot_date": snap_date,
                "source": "eastmoney",
            }
            added += 1

        if reported_total and len(seen) >= reported_total:
            break
        if added == 0 and len(diff) < page_size:
            break

    if len(seen) < 1000:
        raise RuntimeError(f"东财股票池返回数量偏少: {len(seen)}")
    return list(seen.values())


# ================= 单股前复权日K线抓取（往前推 65 自然日，截取最后 40 条有效交易日） =================


def fetch_kline_eastmoney(
    code: str,
    *,
    end_date: str,
    calendar_days: int = 65,
    max_bars: int = 40,
) -> list[dict[str, Any]]:
    """东方财富前复权日K线（按自然日往前推 calendar_days 天拉取，截取最后 max_bars 条有效交易日）。"""
    start_dt = (dt.date.fromisoformat(end_date[:10]) - dt.timedelta(days=calendar_days)).strftime("%Y%m%d")
    params = urllib.parse.urlencode(
        {
            "secid": _eastmoney_secid(code),
            "ut": "fa5fd1943c7b386f172d6893dbfba10b",
            "fields1": "f1,f2,f3,f4,f5,f6",
            "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
            "klt": "101",
            "fqt": "1",
            "beg": start_dt,
            "end": end_date.replace("-", ""),
            "lmt": str(max(calendar_days, max_bars + 25)),
        }
    )
    url = f"https://push2his.eastmoney.com/api/qt/stock/kline/get?{params}"
    text = _http_get(url, referer="https://quote.eastmoney.com/", timeout=5.0, retries=0)
    payload = json.loads(text)
    klines = (payload.get("data") or {}).get("klines") or []
    bars: list[dict[str, Any]] = []
    prev_c: float | None = None
    for line in klines:
        parts = str(line).split(",")
        if len(parts) < 11:
            continue
        date_str = parts[0]
        if date_str > end_date:
            continue
        op = _clean_float(parts[1])
        cl = _clean_float(parts[2])
        hi = _clean_float(parts[3])
        lo = _clean_float(parts[4])
        vol_lots = _clean_float(parts[5])
        amt = _clean_float(parts[6])
        pct = _clean_float(parts[8])
        chg = _clean_float(parts[9])
        turn = _clean_float(parts[10])
        if not (op and cl and hi and lo and op > 0 and cl > 0 and lo > 0):
            continue
        if prev_c is not None and prev_c > 0:
            inferred_prev = prev_c
        elif chg is not None and cl - chg > 0:
            inferred_prev = round(cl - chg, 4)
        else:
            inferred_prev = None
        bars.append(
            {
                "date": date_str,
                "open": op,
                "high": hi,
                "low": lo,
                "close": cl,
                "prev_close": inferred_prev,
                "volume": (vol_lots or 0.0) * 100.0,
                "amount": amt,
                "pct_chg": pct,
                "turnover": turn,
                "source": "eastmoney_qfq",
            }
        )
        if (vol_lots or 0.0) > 0:
            prev_c = cl
    sliced = _slice_effective_trading_bars(bars, end_date=end_date, max_bars=max_bars)
    if not sliced:
        raise RuntimeError(f"eastmoney_qfq 空数据: {code}")
    return sliced


def fetch_kline_tonghuashun(
    code: str,
    *,
    end_date: str,
    calendar_days: int = 65,
    max_bars: int = 40,
) -> list[dict[str, Any]]:
    """同花顺 v6 年度前复权日线（仅加载 65 自然日涉及的年份，截取最后 40 条有效交易日）。"""
    end_dt = dt.date.fromisoformat(end_date[:10])
    start_dt = end_dt - dt.timedelta(days=calendar_days)
    fetch_start_str = (start_dt - dt.timedelta(days=7)).isoformat()
    start_str = start_dt.isoformat()
    years = sorted({(start_dt - dt.timedelta(days=7)).year, end_dt.year})
    prefix = _ths_prefix(code)
    raw_rows: dict[str, dict[str, Any]] = {}

    for year in years:
        url = f"https://d.10jqka.com.cn/v6/line/{prefix}_{code}/01/{year}.js"
        try:
            text = _http_get(url, referer="https://stock.10jqka.com.cn/", timeout=8.0, retries=1)
        except Exception:
            continue
        l_idx = text.find("(")
        r_idx = text.rfind(")")
        if l_idx < 0 or r_idx <= l_idx:
            continue
        payload = json.loads(text[l_idx + 1 : r_idx])
        data_str = str(payload.get("data") or "")
        for item in data_str.split(";"):
            fields = item.split(",")
            if len(fields) < 8 or len(fields[0]) != 8:
                continue
            d_str = f"{fields[0][:4]}-{fields[0][4:6]}-{fields[0][6:8]}"
            if d_str < fetch_start_str or d_str > end_date:
                continue
            op = _clean_float(fields[1])
            hi = _clean_float(fields[2])
            lo = _clean_float(fields[3])
            cl = _clean_float(fields[4])
            vol_shares = _clean_float(fields[5])
            amt = _clean_float(fields[6])
            turn = _clean_float(fields[7])
            if not (op and hi and lo and cl and op > 0 and cl > 0 and lo > 0):
                continue
            raw_rows[d_str] = {
                "date": d_str,
                "open": op,
                "high": hi,
                "low": lo,
                "close": cl,
                "volume": vol_shares or 0.0,
                "amount": amt,
                "turnover": turn,
                "source": "tonghuashun_qfq",
            }

    if not raw_rows:
        raise RuntimeError(f"tonghuashun_qfq 空数据: {code}")

    ordered = [raw_rows[d] for d in sorted(raw_rows.keys())]
    prev_c: float | None = None
    in_window: list[dict[str, Any]] = []
    for row in ordered:
        row["prev_close"] = prev_c
        row["pct_chg"] = ((row["close"] / prev_c - 1.0) * 100.0) if (prev_c and prev_c > 0) else None
        if row["volume"] > 0:
            prev_c = row["close"]
        if row["date"] >= start_str:
            in_window.append(row)

    sliced = _slice_effective_trading_bars(in_window, end_date=end_date, max_bars=max_bars)
    if not sliced:
        raise RuntimeError(f"tonghuashun_qfq 窗口内无有效交易日: {code}")
    return sliced


def fetch_kline_tencent_sohu(
    code: str,
    *,
    end_date: str,
    calendar_days: int = 65,
    max_bars: int = 40,
) -> list[dict[str, Any]]:
    """腾讯 `newfqkline/get` 前复权日K线（内置换手率与成交额，往前推 65 自然日）+ 搜狐日线缺失兜底，截取最后 40 条有效交易日。"""
    sym = _tencent_symbol(code)
    end_dt = dt.date.fromisoformat(end_date[:10])
    start_dt = end_dt - dt.timedelta(days=calendar_days)
    fetch_start = (start_dt - dt.timedelta(days=7)).isoformat()
    start_str = start_dt.isoformat()
    bar_limit = max(calendar_days + 10, max_bars + 30)
    today_cn = dt.datetime.now(CN_TZ).date()
    # 实测腾讯 newfqkline/get 传显式起止日期时仅返回历史归档（不含当日收盘K线）；
    # 近期日期必须省略起止日期，并在解析阶段严格截断 date > end_date 以防未来数据泄漏。
    if (today_cn - end_dt).days <= 5:
        param = f"{sym},day,,,{bar_limit},qfq"
    else:
        param = f"{sym},day,{fetch_start},{end_date},{bar_limit},qfq"

    tx_endpoints = (
        f"https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get?param={param}",
        f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={param}",
    )
    tx_text = ""
    last_tx_err: Exception | None = None
    for tx_url in tx_endpoints:
        try:
            tx_text = _http_get(tx_url, referer="https://gu.qq.com/", timeout=8.0, retries=1)
            if tx_text:
                break
        except Exception as exc:
            last_tx_err = exc
    if not tx_text:
        raise RuntimeError(f"tencent_qfq 请求失败 ({code}): {last_tx_err}")

    tx_payload = json.loads(tx_text)
    sym_data = (tx_payload.get("data") or {}).get(sym) or {}
    raw_list = sym_data.get("qfqday") or sym_data.get("day") or []
    if not raw_list:
        raise RuntimeError(f"tencent_qfq 空数据: {code}")

    need_sohu_supplement = any(
        len(entry) >= 6
        and start_str <= str(entry[0]) <= end_date
        and (_clean_float(entry[5]) or 0.0) > 0
        and (
            len(entry) < 9
            or _clean_float(entry[7]) is None
            or _clean_float(entry[8]) is None
        )
        for entry in raw_list
    )

    turnover_map: dict[str, tuple[float | None, float | None]] = {}
    if need_sohu_supplement:
        try:
            sohu_url = (
                f"https://q.stock.sohu.com/hisHq?code=cn_{code}"
                f"&start={start_str.replace('-', '')}&end={end_date.replace('-', '')}"
                f"&stat=1&order=A&period=d&callback="
            )
            sohu_text = _http_get(sohu_url, referer="https://q.stock.sohu.com/", timeout=7.0, retries=1)
            sohu_payload = json.loads(sohu_text)
            if isinstance(sohu_payload, list) and sohu_payload:
                for item in sohu_payload[0].get("hq") or []:
                    if len(item) >= 10:
                        d_s = str(item[0])
                        amt_wan = _clean_float(item[8])
                        turn_v = _clean_float(str(item[9]).replace("%", ""))
                        turnover_map[d_s] = (amt_wan * 10000.0 if amt_wan is not None else None, turn_v)
        except Exception:
            pass

    bars: list[dict[str, Any]] = []
    prev_c: float | None = None
    for entry in raw_list:
        if len(entry) < 6:
            continue
        d_str = str(entry[0])
        if d_str > end_date:
            continue
        op = _clean_float(entry[1])
        cl = _clean_float(entry[2])
        hi = _clean_float(entry[3])
        lo = _clean_float(entry[4])
        vol_lots = _clean_float(entry[5])
        if not (op and cl and hi and lo and op > 0 and cl > 0 and lo > 0):
            continue
        inline_turn = _clean_float(entry[7]) if len(entry) > 7 else None
        inline_amt_wan = _clean_float(entry[8]) if len(entry) > 8 else None
        inline_amt = inline_amt_wan * 10000.0 if inline_amt_wan is not None else None
        sohu_amt, sohu_turn = turnover_map.get(d_str, (None, None))
        amt = inline_amt if inline_amt is not None else sohu_amt
        turn = inline_turn if inline_turn is not None else sohu_turn
        vol_shares = _normalize_tencent_volume_shares(
            vol_lots,
            code=code,
            close=cl,
            amount=amt,
        )

        pct = ((cl / prev_c - 1.0) * 100.0) if (prev_c and prev_c > 0) else None
        cur_prev = prev_c
        if vol_shares > 0:
            prev_c = cl
        if d_str >= start_str:
            bars.append(
                {
                    "date": d_str,
                    "open": op,
                    "high": hi,
                    "low": lo,
                    "close": cl,
                    "prev_close": cur_prev,
                    "volume": vol_shares,
                    "amount": amt,
                    "pct_chg": pct,
                    "turnover": turn,
                    "source": "tencent_newfqkline" if not need_sohu_supplement else "tencent_qfq+sohu",
                }
            )

    sliced = _slice_effective_trading_bars(bars, end_date=end_date, max_bars=max_bars)
    if not sliced:
        raise RuntimeError(f"tencent_qfq 解析为空: {code}")
    return sliced


def fetch_stock_kline_with_fallback(
    code: str,
    *,
    end_date: str,
    calendar_days: int = 65,
    max_bars: int = 40,
    prefer_index: int = 0,
    expect_end_date: bool = False,
) -> list[dict[str, Any]]:
    """轮询多数据源拉取往前 65 自然日内的最后 40 条有效交易日前复权日K线。"""
    providers = [
        fetch_kline_tencent_sohu,
        fetch_kline_tonghuashun,
        fetch_kline_eastmoney,
    ]
    errors: list[str] = []
    for offset in range(len(providers)):
        fn = providers[(prefer_index + offset) % len(providers)]
        fn_name = getattr(fn, "__name__", type(fn).__name__)
        try:
            bars = fn(code, end_date=end_date, calendar_days=calendar_days, max_bars=max_bars)
            recent_turns = [b.get("turnover") for b in bars[-5:] if (b.get("volume") or 0) > 0]
            if recent_turns and all(t is None for t in recent_turns):
                errors.append(f"{fn_name}: missing_turnover")
                continue
            if expect_end_date and bars[-1]["date"] < end_date:
                errors.append(f"{fn_name}: last_bar={bars[-1]['date']}<{end_date}")
                continue
            return bars
        except Exception as exc:
            errors.append(f"{fn_name}: {exc}")
    raise RuntimeError(" | ".join(errors))


# ================= 历史市值无泄漏推导、盘中交易日校准与主调度 =================


def resolve_latest_completed_trading_date(snapshot_date: str, *, local_only: bool = False, cache: MarketDataCache | None = None) -> str:
    """若当前北京时间处于 `snapshot_date` 盘中未收盘时段（< 15:05），返回最近一个已完整收盘的交易日。"""
    now_cn = dt.datetime.now(CN_TZ)
    today_cn = now_cn.strftime("%Y-%m-%d")
    if snapshot_date != today_cn or (now_cn.hour, now_cn.minute) >= (15, 5):
        return snapshot_date

    # 盘中时段：探测基准股 000001 在 < today_cn 的最近一根完整日K日期
    if not local_only:
        yesterday = (now_cn.date() - dt.timedelta(days=1)).isoformat()
        for fn in (fetch_kline_tencent_sohu, fetch_kline_tonghuashun, fetch_kline_eastmoney):
            try:
                probe = fn("000001", end_date=yesterday, calendar_days=20, max_bars=5)
                if probe:
                    return probe[-1]["date"]
            except Exception:
                continue

    if cache is not None:
        tail = cache.get_stock_tail_bars("000001", (now_cn.date() - dt.timedelta(days=1)).isoformat(), limit=1)
        if tail:
            return str(tail[0]["date"])

    return snapshot_date


def infer_historical_circ_mv(df: pd.DataFrame) -> float | None:
    """在非当日截面（`target_date < snapshot_date`）时，仅由目标日自身真实成交额与换手率反推流通市值（亿元），杜绝未来市值泄漏。"""
    if df is None or df.empty:
        return None
    latest = df.iloc[-1]
    amt = _clean_float(latest.get("amount"))
    turn = _clean_float(latest.get("turnover"))
    if amt and turn and amt > 0 and turn > 0:
        return round((amt / (turn / 100.0)) / 1e8, 4)
    return None


def prepare_market_dataset(
    *,
    as_of_date: str | None = None,
    codes: list[str] | None = None,
    config: SlowClimbConfig = DEFAULT_CONFIG,
    cache: MarketDataCache | None = None,
    workers: int = 8,
    refresh: bool = False,
    local_only: bool = False,
    pre_filter_snapshot: bool = True,
    progress_callback: Callable[[int, int, str], None] | None = None,
) -> dict[str, Any]:
    """准备全市场（或指定代码集）的前复权日K线（往前65自然日截取最后40条有效交易日）与基础信息表排雷元数据。"""
    cache = cache or MarketDataCache()
    cached_rows = cache.load_universe_snapshot()
    cached_basic: dict[str, dict[str, str]] = {
        r["code"]: {"code": r["code"], "name": r["name"], "list_date": r["list_date"]}
        for r in cached_rows
        if r.get("list_date")
    }

    universe_rows: list[dict[str, Any]] = []
    universe_source = "cache"
    universe_errors: list[str] = []

    if not local_only:
        # 1. 获取沪深（+可选北）官方基础信息表（若本地未覆盖全量上市日期则直连上交所+深交所仅需 2 次请求拉齐）
        min_expected_basic = 5100 if not config.include_bse else 5350
        basic_table = dict(cached_basic)
        if refresh or len(basic_table) < min_expected_basic:
            fresh_basic = fetch_official_exchange_basic_table(include_bse=config.include_bse)
            basic_table.update(fresh_basic)

        if len(basic_table) >= 1000:
            try:
                universe_rows = fetch_tencent_batch_quotes(
                    sorted(basic_table.keys()),
                    basic_table=basic_table,
                    include_bse=config.include_bse,
                )
                universe_source = "exchange_basic+tencent"
                cache.save_universe_snapshot(universe_rows)
            except Exception as exc_tx:
                universe_errors.append(f"exchange_basic+tencent: {exc_tx}")

        if not universe_rows:
            try:
                universe_rows = fetch_eastmoney_universe(include_bse=config.include_bse)
                universe_source = "eastmoney"
                cache.save_universe_snapshot(universe_rows)
            except Exception as exc_em:
                universe_errors.append(f"eastmoney: {exc_em}")

    if not universe_rows:
        universe_rows = cache.load_universe_snapshot()
        universe_source = "sqlite_cache"

    if not universe_rows:
        detail = "; ".join(universe_errors) if universe_errors else "local_only 模式下本地缓存为空"
        raise RuntimeError(f"无法获取A股基础信息表与截面行情（{detail}）")

    requested_codes = {normalize_code(c) for c in codes if normalize_code(c)} if codes else None
    eligible_meta: list[dict[str, Any]] = []
    for row in universe_rows:
        c = normalize_code(row["code"])
        if not is_eligible_universe_code(
            c,
            include_chinext=config.include_chinext,
            include_star=config.include_star,
            include_bse=config.include_bse,
        ):
            continue
        if requested_codes is not None and c not in requested_codes:
            continue
        eligible_meta.append(row)

    snap_dates = [r["snapshot_date"] for r in eligible_meta if r.get("snapshot_date")]
    inferred_snap_date = (
        max(set(snap_dates), key=snap_dates.count)
        if snap_dates
        else (cache.latest_cached_trading_date() or dt.date.today().isoformat())
    )

    if as_of_date:
        target_date = str(as_of_date).strip()[:10]
    else:
        target_date = resolve_latest_completed_trading_date(
            inferred_snap_date, local_only=local_only, cache=cache
        )
    is_live_snapshot_date = bool(snap_dates and target_date == inferred_snap_date)

    # 2. 基础信息表级前置过滤（ST、上市日期未满 120 天；当 target_date == snapshot_date 时可无泄漏利用当日截面市值/停牌/涨停加速）
    pre_rejections: dict[str, int] = {}
    kline_candidates: list[dict[str, Any]] = []

    for meta in eligible_meta:
        code = meta["code"]
        name = meta.get("name", "")
        if config.exclude_st and (meta.get("is_st") or is_st_name(name)):
            pre_rejections["is_st"] = pre_rejections.get("is_st", 0) + 1
            continue

        ld_days = compute_list_days(meta.get("list_date"), target_date)
        if ld_days is None:
            pre_rejections["missing_list_date"] = pre_rejections.get("missing_list_date", 0) + 1
            continue
        if ld_days < config.min_list_days:
            pre_rejections["insufficient_list_days"] = pre_rejections.get("insufficient_list_days", 0) + 1
            continue

        if is_live_snapshot_date and pre_filter_snapshot and requested_codes is None:
            vol = _clean_float(meta.get("latest_volume"))
            if vol is not None and vol <= 0:
                pre_rejections["suspended"] = pre_rejections.get("suspended", 0) + 1
                continue
            mv = _clean_float(meta.get("circ_mv"))
            if mv is None or not (config.min_circ_mv <= round(mv, 9) <= config.max_circ_mv):
                pre_rejections["circ_mv_out_of_range"] = pre_rejections.get("circ_mv_out_of_range", 0) + 1
                continue
            pct = _clean_float(meta.get("latest_pct_chg"))
            lim_pct = limit_up_threshold_pct(code, config)
            if pct is not None and round(pct, 9) >= lim_pct:
                pre_rejections["latest_day_limit_up"] = pre_rejections.get("latest_day_limit_up", 0) + 1
                continue

        kline_candidates.append(meta)

    # 3. 断点续传与增量前复权日K线同步（往前推 65 自然日，截取最后 40 条有效交易日）
    cal_days = config.fetch_calendar_days
    max_bars = config.fetch_bars
    now_cn = dt.datetime.now(CN_TZ)
    today_cn_str = now_cn.strftime("%Y-%m-%d")
    require_post_close_ts = (
        not local_only
        and target_date == today_cn_str
        and (now_cn.hour, now_cn.minute) >= (15, 5)
    )
    checkpoint_map = (
        {}
        if refresh
        else cache.get_synced_checkpoint_map(target_date, min_bars=config.min_indicator_bars)
    )
    need_sync: list[dict[str, Any]] = []
    for meta in kline_candidates:
        c = meta["code"]
        cp = checkpoint_map.get(c)
        if cp is None:
            need_sync.append(meta)
            continue
        cp_last_date, cp_updated_at = cp
        expect_today = bool(is_live_snapshot_date and (_clean_float(meta.get("latest_volume")) or 0) > 0)
        if expect_today and cp_last_date != target_date:
            need_sync.append(meta)
            continue
        if expect_today and require_post_close_ts and not _is_post_close_cn(cp_updated_at, target_date):
            need_sync.append(meta)
            continue

    sync_stats = {
        "universe_source": universe_source,
        "snapshot_date": inferred_snap_date,
        "target_date": target_date,
        "cached_hits": len(kline_candidates) - len(need_sync),
        "qt_fast_appended": 0,
        "fetched_ok": 0,
        "fetched_failed": 0,
    }

    # 当日截面极速无除权追加：若昨日 K 线已连续入库且 qt_prev_close 与昨日收盘价一致，直接追加当日 qt 行
    if is_live_snapshot_date and not local_only and not refresh and need_sync:
        prev_trading_date: str | None = None
        try:
            probe_bars = fetch_kline_tencent_sohu("000001", end_date=target_date, calendar_days=20, max_bars=5)
            prev_dates = [b["date"] for b in probe_bars if b["date"] < target_date]
            if prev_dates:
                prev_trading_date = prev_dates[-1]
        except Exception:
            prev_trading_date = None

        if prev_trading_date:
            tail_map = cache.get_tail_bars_and_counts(
                [m["code"] for m in need_sync],
                prev_trading_date,
                calendar_days=cal_days,
            )
            append_items: list[tuple[str, str, list[dict[str, Any]], bool]] = []
            remaining_sync: list[dict[str, Any]] = []
            for meta in need_sync:
                c = meta["code"]
                tail = tail_map.get(c)
                op = _clean_float(meta.get("latest_open"))
                hi = _clean_float(meta.get("latest_high"))
                lo = _clean_float(meta.get("latest_low"))
                cl = _clean_float(meta.get("latest_price"))
                pre = _clean_float(meta.get("latest_prev_close"))
                vol = _clean_float(meta.get("latest_volume"))
                amt = _clean_float(meta.get("latest_amount"))
                turn = _clean_float(meta.get("latest_turnover"))
                pct = _clean_float(meta.get("latest_pct_chg"))
                valid_qt = (
                    meta.get("snapshot_date") == target_date
                    and tail is not None
                    and tail[0] == prev_trading_date
                    and tail[2] >= max_bars - 1
                    and all(v is not None and v > 0 for v in (op, hi, lo, cl, pre, vol, amt, turn))
                    and hi >= max(op, cl) >= min(op, cl) >= lo
                    and abs(pre - tail[1]) <= 0.011
                )
                if valid_qt:
                    if pct is None:
                        pct = (cl / pre - 1.0) * 100.0
                    bar = {
                        "date": target_date,
                        "open": op,
                        "high": hi,
                        "low": lo,
                        "close": cl,
                        "prev_close": pre,
                        "volume": vol,
                        "amount": amt,
                        "pct_chg": pct,
                        "turnover": turn,
                        "source": "tencent_qt_append",
                    }
                    append_items.append((c, target_date, [bar], False))
                else:
                    remaining_sync.append(meta)

            if append_items:
                cache.save_stock_bars_batch(append_items)
                sync_stats["qt_fast_appended"] = len(append_items)
            need_sync = remaining_sync

    if not local_only and need_sync:
        total_todo = len(need_sync)
        done_count = 0
        pending_batch: list[tuple[str, str, list[dict[str, Any]], bool]] = []
        batch_lock = threading.Lock()

        def sync_one(meta: dict[str, Any]) -> tuple[str, list[dict[str, Any]], bool]:
            c = meta["code"]
            expect_today = bool(is_live_snapshot_date and (_clean_float(meta.get("latest_volume")) or 0) > 0)
            bars = fetch_stock_kline_with_fallback(
                c,
                end_date=target_date,
                calendar_days=cal_days,
                max_bars=max_bars,
                prefer_index=0,
                expect_end_date=expect_today,
            )
            return c, bars, True

        with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
            futures = {pool.submit(sync_one, m): m["code"] for m in need_sync}
            for fut in as_completed(futures):
                c = futures[fut]
                done_count += 1
                try:
                    code_done, bars, replace_hist = fut.result()
                    with batch_lock:
                        pending_batch.append((code_done, target_date, bars or [], replace_hist))
                        sync_stats["fetched_ok"] += 1
                        if len(pending_batch) >= 50:
                            cache.save_stock_bars_batch(pending_batch)
                            pending_batch.clear()
                except Exception:
                    sync_stats["fetched_failed"] += 1
                if progress_callback and (done_count % 100 == 0 or done_count == total_todo):
                    progress_callback(done_count, total_todo, c)

        if pending_batch:
            cache.save_stock_bars_batch(pending_batch)
            pending_batch.clear()

    # 4. 组装待评分数据集（严格传入基础信息表中的 list_date，绝不使用 len(df) 充当上市天数）
    candidate_codes = [m["code"] for m in kline_candidates]
    bars_by_code = cache.load_bars_for_codes(
        candidate_codes,
        as_of_date=target_date,
        calendar_days=cal_days,
        limit_per_code=max_bars,
    )

    universe_items: list[dict[str, Any]] = []
    for meta in kline_candidates:
        c = meta["code"]
        df = bars_by_code.get(c, pd.DataFrame())
        list_date = meta.get("list_date")
        list_days = compute_list_days(list_date, target_date)

        if is_live_snapshot_date and meta.get("circ_mv") is not None:
            circ_mv = float(meta["circ_mv"])
        else:
            circ_mv = infer_historical_circ_mv(df)

        universe_items.append(
            {
                "code": c,
                "name": meta.get("name", ""),
                "is_st": bool(meta.get("is_st") or is_st_name(meta.get("name", ""))),
                "list_date": list_date,
                "list_days": list_days,
                "circ_mv": circ_mv,
                "bars": df,
            }
        )

    return {
        "as_of_date": target_date,
        "total_universe_count": len(eligible_meta),
        "pre_filtered_rejections": pre_rejections,
        "sync_stats": sync_stats,
        "universe_items": universe_items,
    }
