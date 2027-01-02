import { createRequire } from "node:module";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo, statSignature } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import {
  WATCH_SCORE_VERSION,
  isMainBoardCode,
  normalizeDailyBars,
  scoreWatchCandidate,
} from "./first-board-watch-score.js";
import {
  BULL_BEAR_VERSION,
  buildUnifiedSectorIndex,
  extractStockMetrics,
  getLimitRatioPct,
  isPriceLimitUp,
  scorePoolBullBear,
} from "./sector-bull-bear.js";
import {
  BUY_SCORE_VERSION,
  MIN_OPEN_PCT,
  MAX_OPEN_PCT,
  TOP_PERCENT_RATIO,
  scoreBuyCandidate,
  selectTopPercent,
  summarizeBacktestBuckets,
} from "./first-board-buy-score.js";
import { loadMarketBullBearContext } from "./sector-bull-bear-service.js";
import { selectRelativeBears } from "./sub-topic-focus.js";
import { MARKET_ACTIVE_THEMES_PATH, buildDailyActiveThemePools, detectMorningBurstThemes, ensureMarketActiveThemesForDates, matchCandidateToActiveTheme } from "./market-active-themes.js";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";
import { BACKTEST_CONCEPT_POOL_PATH, CONCEPT_REGISTRY_PATH, loadConceptRegistry } from "./concept-registry.js";
import {
  BACKTEST_BASE_TOPICS_PATH,
  BACKTEST_BASELINE_VERSION,
  THS_REASON_HISTORY_PATH,
  ensureBacktestPoolsInitialized,
  ensureThsReasonsPersistedForDates,
  getPointInTimeTopicsSignature,
  loadPointInTimeTopics,
  resetBacktestPoolsToCleanBaseline,
  runAutoAiClassify,
} from "./ai-auto-classify-service.js";
import {
  buildEphemeralConceptRegistry,
  buildPointInTimeConceptRegistry,
  buildPointInTimeTopics,
  loadAiDecisions,
  loadTopicLifecycle,
} from "./ai-topic-classifier.js";
import { topicCalendar } from "./topic-calendar.js";

const require = createRequire(path.join(process.cwd(), "package.json"));
const duckdb = require("duckdb");

const ROOT = process.cwd();
const FIVE_MIN_DIR = path.join(ROOT, "5分钟数据");
const INTRADAY_DIR = path.join(ROOT, "data", "intraday_5m");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
export const DAILY_BUY_SIGNALS_PATH = path.join(ROOT, "data", "daily_buy_signals.json");
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "动态观察仓"]);
const MAX_SAVED_SIGNAL_DAYS = 60;

export async function loadDailyBuySignals() {
  const raw = await readJsonMemo(DAILY_BUY_SIGNALS_PATH, { version: 1, byDate: {} });
  return {
    version: 1,
    updatedAt: raw?.updatedAt || null,
    byDate: raw?.byDate && typeof raw.byDate === "object" ? raw.byDate : {},
  };
}

async function saveDailyBuySignalAtomic(signalDate, payload, source = "scheduled_0930") {
  const store = await loadDailyBuySignals();
  const nextByDate = { ...(store.byDate || {}) };
  nextByDate[signalDate] = {
    capturedAt: new Date().toISOString(),
    source,
    payload,
  };
  const keepDates = Object.keys(nextByDate).sort().slice(-MAX_SAVED_SIGNAL_DAYS);
  const trimmed = {};
  for (const d of keepDates) trimmed[d] = nextByDate[d];
  const next = {
    version: 1,
    updatedAt: new Date().toISOString(),
    byDate: trimmed,
  };
  mkdirSync(path.dirname(DAILY_BUY_SIGNALS_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(DAILY_BUY_SIGNALS_PATH), ".daily_buy_signals.writing.json");
  writeFileSync(stagePath, JSON.stringify(next), "utf8");
  renameSync(stagePath, DAILY_BUY_SIGNALS_PATH);
  invalidateJsonMemo(DAILY_BUY_SIGNALS_PATH);
  return next.byDate[signalDate];
}

function roundNum(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function computeOutcomeFromQuotes(code, name, tQuote, t1Quote) {
  if (!tQuote || !Number.isFinite(tQuote.open) || tQuote.open <= 0 || !Number.isFinite(tQuote.close) || tQuote.close <= 0) {
    return null;
  }
  const preClose = Number.isFinite(tQuote.preClose) && tQuote.preClose > 0 ? tQuote.preClose : null;
  const tLimitRatio = getLimitRatioPct(code, name);
  const promotedTo2Board = preClose ? isPriceLimitUp(tQuote.close, preClose, tLimitRatio) : false;
  const tClosePct = preClose ? ((tQuote.close - preClose) / preClose) * 100 : null;
  const tHighPct = preClose && Number.isFinite(tQuote.high) ? ((tQuote.high - preClose) / preClose) * 100 : null;
  const tLowPct = preClose && Number.isFinite(tQuote.low) ? ((tQuote.low - preClose) / preClose) * 100 : null;
  const openToClosePct = ((tQuote.close - tQuote.open) / tQuote.open) * 100;
  const openToHighPct = Number.isFinite(tQuote.high) ? ((tQuote.high - tQuote.open) / tQuote.open) * 100 : null;

  let nextOpenPnlPct = null;
  let nextHighPnlPct = null;
  let nextClosePnlPct = null;
  if (t1Quote && Number.isFinite(t1Quote.open) && t1Quote.open > 0) {
    nextOpenPnlPct = ((t1Quote.open - tQuote.open) / tQuote.open) * 100;
    if (Number.isFinite(t1Quote.high) && t1Quote.high > 0) {
      nextHighPnlPct = ((t1Quote.high - tQuote.open) / tQuote.open) * 100;
    }
    if (Number.isFinite(t1Quote.close) && t1Quote.close > 0) {
      nextClosePnlPct = ((t1Quote.close - tQuote.open) / tQuote.open) * 100;
    }
  }

  return {
    tOpenPct: roundNum(tQuote.openPct, 2),
    tClosePct: roundNum(tClosePct, 2),
    tHighPct: roundNum(tHighPct, 2),
    tLowPct: roundNum(tLowPct, 2),
    promotedTo2Board,
    openToClosePct: roundNum(openToClosePct, 2),
    openToHighPct: roundNum(openToHighPct, 2),
    hasT1: nextOpenPnlPct !== null,
    nextOpenPnlPct: roundNum(nextOpenPnlPct, 2),
    nextHighPnlPct: roundNum(nextHighPnlPct, 2),
    nextClosePnlPct: roundNum(nextClosePnlPct, 2),
  };
}

async function enrichSavedSnapshotWithOutcomes(savedPayload, signalParquet, t1Parquet, todayCst) {
  if (!signalParquet) return savedPayload;
  const [dayQ, nextQ] = await Promise.all([
    querySingleDayQuotes(signalParquet.path),
    t1Parquet ? querySingleDayQuotes(t1Parquet.path) : Promise.resolve(new Map()),
  ]);
  const mergeList = (list) =>
    (Array.isArray(list) ? list : []).map((item) => {
      const code = normalizeCode(item?.code);
      const tQuote = dayQ.get(code) || null;
      const t1Quote = nextQ.get(code) || null;
      const outcome = computeOutcomeFromQuotes(code, item?.name || code, tQuote, t1Quote);
      return outcome ? { ...item, outcome } : item;
    });
  const gradeS = mergeList(savedPayload.gradeS);
  const gradeA = mergeList(savedPayload.gradeA);
  const gradeB = mergeList(savedPayload.gradeB);
  const gradeC = mergeList(savedPayload.gradeC);
  const filteredHighOpen = mergeList(savedPayload.filteredHighOpen);
  const allMerged = [...gradeS, ...gradeA, ...gradeB, ...gradeC, ...filteredHighOpen];
  return {
    ...savedPayload,
    mode: savedPayload.signalDate && savedPayload.signalDate < todayCst ? "historical" : (savedPayload.mode || "live"),
    t1Date: t1Parquet?.date || savedPayload.t1Date || null,
    buckets: summarizeBacktestBuckets(allMerged),
    gradeS,
    gradeA,
    gradeB,
    gradeC,
    filteredHighOpen,
  };
}

const CIRC_SHARES_TTL_MS = 6 * 60 * 60 * 1000;
const circSharesMemo = new Map();
const BACKTEST_LRU_LIMIT = 6;
const backtestMemo = new Map();

function touchMemo(map, key, val, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > limit) map.delete(map.keys().next().value);
}

export function getTodayCstDate() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export async function listParquetFilesUpTo(targetDate = "9999-12-31", limit = 120) {
  const targetCompact = String(targetDate || "").replace(/-/g, "");
  const items = [];
  const entries = await readdir(FIVE_MIN_DIR, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{4}$/.test(entry.name)) continue;
    const yearDir = path.join(FIVE_MIN_DIR, entry.name);
    const files = await readdir(yearDir).catch(() => []);
    for (const file of files) {
      const m = /^(\d{8})\.parquet$/.exec(file);
      if (m && m[1] <= targetCompact) {
        items.push({
          date: `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`,
          compact: m[1],
          path: path.join(yearDir, file),
        });
      }
    }
  }
  return items.sort((a, b) => a.compact.localeCompare(b.compact)).slice(-limit);
}

async function listNextParquetAfter(targetDate) {
  const targetCompact = String(targetDate || "").replace(/-/g, "");
  const items = [];
  const entries = await readdir(FIVE_MIN_DIR, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{4}$/.test(entry.name)) continue;
    const yearDir = path.join(FIVE_MIN_DIR, entry.name);
    const files = await readdir(yearDir).catch(() => []);
    for (const file of files) {
      const m = /^(\d{8})\.parquet$/.exec(file);
      if (m && m[1] > targetCompact) {
        items.push({
          date: `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`,
          compact: m[1],
          path: path.join(yearDir, file),
        });
      }
    }
  }
  return items.sort((a, b) => a.compact.localeCompare(b.compact))[0] || null;
}

function toTencentSymbol(code) {
  const norm = normalizeCode(code);
  return `${norm.startsWith("6") ? "sh" : "sz"}${norm}`;
}

/**
 * 批量拉取腾讯实时行情（含 09:25 竞价开盘价、昨收、现价、成交额、流通市值）。
 */
export async function fetchTencentLiveQuotes(codes) {
  const unique = [...new Set((codes || []).map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c)))];
  const result = new Map();
  const chunks = [];
  for (let i = 0; i < unique.length; i += 80) chunks.push(unique.slice(i, i + 80));

  for (const chunk of chunks) {
    const symbols = chunk.map(toTencentSymbol).join(",");
    const res = await fetch(`https://qt.gtimg.cn/q=${symbols}`, {
      cache: "no-store",
      headers: { Referer: "https://gu.qq.com/", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    if (!res?.ok) continue;
    const text = new TextDecoder("gb18030").decode(await res.arrayBuffer());
    for (const line of text.split(/;\s*/)) {
      const m = /^v_[a-z]{2}(\d{6})="([\s\S]*)"$/.exec(line.trim());
      if (!m) continue;
      const code = normalizeCode(m[1]);
      const fields = m[2].split("~");
      const name = String(fields[1] || "").trim();
      const price = Number(fields[3]);
      const preClose = Number(fields[4]);
      const open = Number(fields[5]);
      const high = Number(fields[33]);
      const low = Number(fields[34]);
      const volRaw = Number(fields[6]);
      const f35Parts = String(fields[35] || "").split("/");
      const amountYuanExact = Number(f35Parts[2]);
      const amountWan = Number(fields[37]);
      const circMvYi = Number(fields[44]);
      const stamp = String(fields[30] || "").trim(); // YYYYMMDDHHMMSS
      if (!Number.isFinite(preClose) || preClose <= 0 || !Number.isFinite(open) || open <= 0) continue;

      const limitRatio = getLimitRatioPct(code, name);
      const openPct = ((open - preClose) / preClose) * 100;
      const pct = Number.isFinite(price) && price > 0 ? ((price - preClose) / preClose) * 100 : null;
      const isOneWordUp = isPriceLimitUp(open, preClose, limitRatio) && (!Number.isFinite(low) || low <= 0 || low >= open - 0.005);
      const shares = Number.isFinite(price) && price > 0 && Number.isFinite(circMvYi) && circMvYi > 0
        ? (circMvYi * 1e8) / price
        : null;
      if (shares !== null) {
        circSharesMemo.set(code, { shares, fetchedAt: Date.now() });
      }
      result.set(code, {
        code,
        name,
        open,
        preClose,
        close: Number.isFinite(price) && price > 0 ? price : open,
        high: Number.isFinite(high) && high > 0 ? high : open,
        low: Number.isFinite(low) && low > 0 ? low : open,
        openPct,
        pct,
        vol: Number.isFinite(volRaw) && volRaw > 0 ? volRaw : 0,
        amount:
          Number.isFinite(amountYuanExact) && amountYuanExact > 0
            ? amountYuanExact
            : Number.isFinite(amountWan) && amountWan > 0
              ? amountWan * 1e4
              : 0,
        limitRatio,
        isOneWordUp,
        quoteTime: stamp,
      });
    }
  }
  return result;
}

export async function getCircSharesMap(codes) {
  const unique = [...new Set((codes || []).map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c)))];
  const now = Date.now();
  const out = new Map();
  const missing = [];
  for (const code of unique) {
    const cached = circSharesMemo.get(code);
    if (cached && now - cached.fetchedAt < CIRC_SHARES_TTL_MS) {
      out.set(code, cached.shares);
    } else {
      missing.push(code);
    }
  }
  if (missing.length) {
    const fetched = await fetchTencentLiveQuotes(missing);
    for (const code of missing) {
      const cached = circSharesMemo.get(code);
      if (cached) out.set(code, cached.shares);
      else if (fetched.has(code)) {
        const q = fetched.get(code);
        if (q.close > 0 && q.amount > 0) {
          // 腾讯已在 fetchTencentLiveQuotes 内写入 circSharesMemo
        }
      }
    }
  }
  return out;
}

export async function queryBarsViaDuckDb(filePaths, codes = null) {
  if (!filePaths.length) return new Map();
  const db = new duckdb.Database(":memory:");
  try {
    const filePlaceholders = filePaths.map(() => "?").join(",");
    const hasFilter = Array.isArray(codes) && codes.length > 0;
    const whereClause = hasFilter ? `where left(code, 6) in (${codes.map(() => "?").join(",")})` : "";
    const sql = `
      with raw as (
        select left(code, 6) as code,
               replace(date::varchar, '-', '') as d,
               trade_time::varchar as t,
               open::double as op,
               high::double as hi,
               low::double as lo,
               close::double as cl,
               pre_close::double as pc,
               vol::double as vol,
               amount::double as amt
        from read_parquet([${filePlaceholders}], union_by_name=true)
        ${whereClause}
      ),
      agg as (
        select code,
               d as date,
               arg_min(op, t) as open,
               max(hi) as high,
               min(lo) as low,
               arg_max(cl, t) as close,
               arg_min(pc, t) as preClose,
               case when count(*) > 1 then sum(vol) else max(vol) end as vol,
               case when count(*) > 1 then sum(amt) else max(amt) end as amt
        from raw
        group by code, d
      )
      select code, date, open, high, low, close, preClose, vol, amt
      from agg
      where preClose > 0 and close > 0
      order by code, date
    `;
    const params = hasFilter ? [...filePaths, ...codes] : filePaths;
    const rows = await new Promise((resolve, reject) => {
      db.all(sql, ...params, (err, res) => (err ? reject(err) : resolve(res)));
    });
    const byCode = new Map();
    for (const row of rows) {
      const code = normalizeCode(row.code);
      if (!/^\d{6}$/.test(code)) continue;
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(row);
    }
    return byCode;
  } finally {
    db.close();
  }
}

async function querySingleDayQuotes(filePath) {
  if (!filePath) return new Map();
  const byCode = await queryBarsViaDuckDb([filePath], null);
  const map = new Map();
  for (const [code, rows] of byCode.entries()) {
    const r = rows.at(-1);
    if (!r) continue;
    const openPct = r.preClose > 0 ? ((r.open - r.preClose) / r.preClose) * 100 : null;
    const pct = r.preClose > 0 ? ((r.close - r.preClose) / r.preClose) * 100 : null;
    map.set(code, {
      code,
      open: r.open,
      preClose: r.preClose,
      close: r.close,
      high: r.high,
      low: r.low,
      vol: r.vol,
      amt: r.amt,
      openPct,
      pct,
    });
  }
  return map;
}

async function readFirst5mVolRatio(dateStr, code, prevDayVol) {
  if (!Number.isFinite(prevDayVol) || prevDayVol <= 0) return null;
  try {
    const p = path.join(INTRADAY_DIR, dateStr, `${normalizeCode(code)}.json`);
    const raw = JSON.parse(await readFile(p, "utf8"));
    const firstBar = Array.isArray(raw?.bars) ? raw.bars[0] : null;
    if (!firstBar || !Number.isFinite(Number(firstBar.volume))) return null;
    const barVol = Number(firstBar.volume);
    if (barVol <= 0) return null;
    // 腾讯分时 volume 单位为手，与可能为股的 prevDayVol 做数量级对齐
    const ratioRaw = barVol / prevDayVol;
    if (ratioRaw > 0 && ratioRaw <= 1) return ratioRaw;
    const ratioShares = (barVol * 100) / prevDayVol;
    if (ratioShares > 0 && ratioShares <= 1) return ratioShares;
    return null;
  } catch {
    return null;
  }
}

export function buildTopicAndSectorHint(topicsData, sectorMapData) {
  const codeToTopics = new Map();
  for (const root of topicsData?.topics || []) {
    if (!root || root.dynamic) continue;
    const title = String(root.title || "").trim();
    if (!title || EXCLUDED_ROOT_TITLES.has(title)) continue;
    const walk = (node) => {
      if (node.node_type === "stock" && node.stock_code) {
        const code = normalizeCode(node.stock_code);
        if (!codeToTopics.has(code)) codeToTopics.set(code, new Set());
        codeToTopics.get(code).add(title);
      }
      for (const child of node.children || []) walk(child);
    };
    walk(root);
  }
  const codeToPrimaryHint = new Map();
  for (const stock of sectorMapData?.stocks || []) {
    const code = normalizeCode(stock.code);
    if (!/^\d{6}$/.test(code)) continue;
    const firstCls = (stock.classifications || [])[0] || {};
    const parts = [stock.primary_sector || firstCls.primary_sector || "", firstCls.secondary_sector || ""].filter(Boolean);
    if (parts.length) codeToPrimaryHint.set(code, parts.join(" / "));
  }
  return { codeToTopics, codeToPrimaryHint };
}

function buildPeerQuotesMapFromDaily(quotesMap, nameMap) {
  const peerQuotes = new Map();
  for (const [code, q] of quotesMap.entries()) {
    const name = nameMap.get(code) || code;
    const limitRatio = getLimitRatioPct(code, name);
    peerQuotes.set(code, {
      openPct: q.openPct,
      pct: q.pct,
      limitRatio,
      isLimitUp: isPriceLimitUp(q.close, q.preClose, limitRatio),
    });
  }
  return peerQuotes;
}

/**
 * 单日买入评分（自动支持「历史复盘模式」与「实时 09:25 竞价模式」）
 */
export async function computeSingleDayBuyScore({
  dateParam = "",
  mode = "auto",
  includeAllWatch = false,
  saveSnapshot = false,
  snapshotSource = "live",
  forceSave = false,
} = {}) {
  return runDailyMarketTask(async () => {
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam || "").trim())
      ? String(dateParam).trim()
      : "";
    const allParquets = await listParquetFilesUpTo("9999-12-31", 120);
    if (allParquets.length < 2) {
      throw new Error("本地可用行情 Parquet 文件不足 2 个交易日");
    }

    const latestParquet = allParquets.at(-1);
    const todayCst = getTodayCstDate();
    const isLiveMode =
      mode === "live" ||
      (cleanDate && cleanDate > latestParquet.date) ||
      (!cleanDate && mode === "auto" && todayCst > latestParquet.date);

    // 若为默认 auto 模式且对应日期已有 09:30 自动定时快照，优先返回锁定的开盘竞价快照（若当日 Parquet 已落盘则仅合并最新走势 outcome，绝不覆盖锁定评分）
    if (mode === "auto" && !includeAllWatch && !saveSnapshot) {
      const store = await loadDailyBuySignals();
      const targetKey = cleanDate || (store.byDate?.[todayCst] ? todayCst : latestParquet.date);
      const saved = store.byDate?.[targetKey];
      if (saved?.payload) {
        const idx = allParquets.findIndex((p) => p.date === targetKey);
        const sigPq = idx >= 0 ? allParquets[idx] : null;
        const t1Pq = idx >= 0 ? (allParquets[idx + 1] || null) : null;
        const enriched = await enrichSavedSnapshotWithOutcomes(saved.payload, sigPq, t1Pq, todayCst);
        return {
          ...enriched,
          snapshotSource: saved.source || "scheduled_0930",
          capturedAt: saved.capturedAt || null,
        };
      }
    }

    let signalDate;
    let watchDate;
    let watchParquets;
    let signalParquet = null;
    let t1Parquet = null;

    if (isLiveMode) {
      const prevParquets = allParquets.filter((p) => p.date < todayCst);
      if (!prevParquets.length) {
        throw new Error("缺少昨日观察池行情 Parquet 文件");
      }
      watchDate = prevParquets.at(-1).date;
      signalDate = todayCst;
      watchParquets = prevParquets.slice(-65);
    } else {
      const target = cleanDate || latestParquet.date;
      const idx = allParquets.findIndex((p) => p.date === target);
      if (idx < 1) {
        const olderIdx = allParquets.filter((p) => p.date <= target).length - 1;
        if (olderIdx < 1) throw new Error(`未找到 ${target} 及其前一交易日的历史行情`);
        signalParquet = allParquets[olderIdx];
        watchDate = allParquets[olderIdx - 1].date;
        watchParquets = allParquets.slice(Math.max(0, olderIdx - 65), olderIdx);
        t1Parquet = allParquets[olderIdx + 1] || null;
      } else {
        signalParquet = allParquets[idx];
        watchDate = allParquets[idx - 1].date;
        watchParquets = allParquets.slice(Math.max(0, idx - 65), idx);
        t1Parquet = allParquets[idx + 1] || null;
      }
      signalDate = signalParquet.date;
    }

    const prev2Date = watchParquets.length >= 2 ? watchParquets[watchParquets.length - 2].date : null;
    const [watchDaily, prev2Daily, pitTopicsRes, sectorMapData, watchBullBearCtx] = await Promise.all([
      loadDailyMarket(watchDate, { localOnly: true }),
      prev2Date ? loadDailyMarket(prev2Date, { localOnly: true }) : Promise.resolve(null),
      loadPointInTimeTopics(watchDate),
      readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      loadMarketBullBearContext(watchDate),
    ]);
    const topicsData = pitTopicsRes.topicsData;

    if (watchDaily?.error) throw new Error(watchDaily.error);
    const { codeToTopics, codeToPrimaryHint } = buildTopicAndSectorHint(topicsData, sectorMapData);
    const prev2LimitSet = new Set(
      (!prev2Daily?.error && Array.isArray(prev2Daily?.limitUpStocks))
        ? prev2Daily.limitUpStocks.map((s) => normalizeCode(s.code))
        : [],
    );

    const watchMainFirstBoards = (watchDaily.limitUpStocks || []).filter((s) => {
      const code = normalizeCode(s.code);
      return isMainBoardCode(code) && !prev2LimitSet.has(code);
    });
    const mainCodes = watchMainFirstBoards.map((s) => normalizeCode(s.code));

    // 自动补齐 T-1 日未归类首板的 AI 题材归类与全量概念成分股（已归类则零耗时跳过）
    let aiAutoSummary = null;
    let activeWatchBullBearCtx = watchBullBearCtx;
    if (mainCodes.length > 0) {
      const autoRes = await runAutoAiClassify({
        dates: [watchDate],
        codesByDate: new Map([[watchDate, mainCodes]]),
        onlyUnclassified: true,
        maxTotalStocks: 40,
        targetPool: isLiveMode ? "live" : "backtest",
      }).catch((err) => ({
        newlyClassifiedCount: 0,
        syncedConcepts: [],
        createdRoots: [],
        createdSubGroups: [],
        quotaWarning: { level: "warn", code: "AUTO_CLASSIFY_ERROR", message: `自动 AI 归类跳过：${err.message}` },
        balanceInfo: null,
      }));
      aiAutoSummary = {
        newlyClassifiedCount: autoRes.newlyClassifiedCount || 0,
        syncedConceptCount: autoRes.syncedConcepts?.length || 0,
        createdRoots: autoRes.createdRoots || [],
        createdSubGroups: autoRes.createdSubGroups || [],
        quotaWarning: autoRes.quotaWarning || null,
        balanceInfo: autoRes.balanceInfo || null,
      };
      if (aiAutoSummary.newlyClassifiedCount > 0 || aiAutoSummary.syncedConceptCount > 0) {
        activeWatchBullBearCtx = await loadMarketBullBearContext(watchDate);
      }
    }

    const [barsByCode, circSharesMap, latestPitRes, historyStoreForFocus] = await Promise.all([
      queryBarsViaDuckDb(watchParquets.map((p) => p.path), mainCodes),
      getCircSharesMap(mainCodes),
      aiAutoSummary?.newlyClassifiedCount > 0 || aiAutoSummary?.syncedConceptCount > 0
        ? loadPointInTimeTopics(watchDate)
        : Promise.resolve(pitTopicsRes),
      readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
    ]);
    const latestTopicsRaw = latestPitRes.topicsData;
    const activeConceptRegistry = latestPitRes.conceptRegistry || null;
    const dailyThemesMap = await ensureMarketActiveThemesForDates([watchDate], {
      historyStore: historyStoreForFocus,
      tradingDays: allParquets.map((p) => p.date),
      conceptRegistry: activeConceptRegistry,
    });
    const dailyT1Themes = dailyThemesMap.get(watchDate) || [];
    const t1ThemePoolPreview = buildDailyActiveThemePools({
      dailyThemes: dailyT1Themes,
      morningBursts: [],
      conceptRegistry: activeConceptRegistry,
    });
    const activeHints = aiAutoSummary?.newlyClassifiedCount > 0
      ? buildTopicAndSectorHint(latestTopicsRaw, sectorMapData)
      : { codeToTopics, codeToPrimaryHint };

    // 计算 T-1 观察评分候选
    const watchCandidates = [];
    const peerCodeSet = new Set(mainCodes);
    const unionReportMap = new Map();
    const basePoolMap = new Map();
    for (const th of t1ThemePoolPreview) {
      for (const mCode of th.memberCodes || []) peerCodeSet.add(mCode);
    }

    for (const s of watchMainFirstBoards) {
      const code = normalizeCode(s.code);
      const name = String(s.name || "").trim() || code;
      const shares = circSharesMap.get(code) ?? null;
      const bars = normalizeDailyBars(barsByCode.get(code) || [], shares);
      const todayBar = bars.at(-1);
      const circMvYi = shares && todayBar?.close ? (shares * todayBar.close) / 1e8 : null;

      const union = activeWatchBullBearCtx.getStockUnionReport(code, { minScore: 50, maxItems: 0 });
      const basePool = activeWatchBullBearCtx.index.getStockUnionPool(code);
      unionReportMap.set(code, union);
      basePoolMap.set(code, basePool);

      const maxGroupLimitUps = Math.max(1, union.limitUpCount || 1);
      let bestLabel = "独立首板";
      if (union.groups.length > 0 && maxGroupLimitUps > 1) {
        bestLabel = union.groups.length === 1
          ? `${union.groups[0].type === "topic" ? "题材" : "产业"}「${union.groups[0].label}」${maxGroupLimitUps}涨停`
          : `并集(${union.groups.length}类) ${maxGroupLimitUps}涨停`;
      }

      const scored = scoreWatchCandidate({
        code,
        name,
        bars,
        circMvYi,
        sectorAssist: { maxGroupLimitUps, label: bestLabel },
      });
      if (!scored.eligible) continue;
      if (!includeAllWatch && scored.grade !== "A" && scored.grade !== "B") continue;

      watchCandidates.push({
        ...scored,
        topics: [...(activeHints.codeToTopics.get(code) || [])],
        sectorHint: activeHints.codeToPrimaryHint.get(code) || "",
        watchAmountYi: Number((Number(s.amount || 0) / 1e8).toFixed(2)),
        watchPrevVol: todayBar?.vol || null,
      });

      for (const b of selectTopPercent(union.bears, TOP_PERCENT_RATIO)) peerCodeSet.add(b.code);
      for (const b of selectTopPercent(union.bulls, TOP_PERCENT_RATIO)) peerCodeSet.add(b.code);
      if (!union.bears?.length) {
        for (const rb of selectRelativeBears(basePool.codes, activeWatchBullBearCtx.metricsByCode, { excludeCode: code, minCount: 3 })) {
          peerCodeSet.add(rb.code);
        }
      }
    }

    // 加载 T 日与 T+1 日行情
    let tQuotesMap;
    let peerQuotesMap;
    let t1QuotesMap = new Map();
    let quoteTime = null;

    if (isLiveMode) {
      const liveMap = await fetchTencentLiveQuotes([...peerCodeSet]);
      tQuotesMap = liveMap;
      peerQuotesMap = new Map();
      for (const [code, q] of liveMap.entries()) {
        if (q.quoteTime && (!quoteTime || q.quoteTime > quoteTime)) quoteTime = q.quoteTime;
        peerQuotesMap.set(code, {
          openPct: q.openPct,
          pct: q.pct,
          limitRatio: q.limitRatio,
        });
      }
    } else {
      const [dayQ, nextQ] = await Promise.all([
        querySingleDayQuotes(signalParquet.path),
        t1Parquet ? querySingleDayQuotes(t1Parquet.path) : Promise.resolve(new Map()),
      ]);
      tQuotesMap = dayQ;
      t1QuotesMap = nextQ;
      peerQuotesMap = buildPeerQuotesMapFromDaily(dayQ, activeWatchBullBearCtx.index.codeToName);
    }

    // T 日 9:25 早盘突发主线识别 + 合并 T-1 活跃主线池
    const morningBurstThemes = detectMorningBurstThemes({
      peerQuotesMap,
      watchMetricsByCode: activeWatchBullBearCtx.metricsByCode,
      conceptRegistry: activeConceptRegistry,
      nameMap: activeWatchBullBearCtx.index.codeToName,
    });
    const activeThemesForDay = buildDailyActiveThemePools({
      dailyThemes: dailyT1Themes,
      morningBursts: morningBurstThemes,
      conceptRegistry: activeConceptRegistry,
    });

    // 逐只计算买入评分
    const results = [];
    for (const candidate of watchCandidates) {
      const union = unionReportMap.get(candidate.code);
      const rawT = tQuotesMap.get(candidate.code) || null;
      const limitRatio = getLimitRatioPct(candidate.code, candidate.name);
      const tQuote = rawT
        ? {
            ...rawT,
            isOneWordUp:
              rawT.isOneWordUp ??
              (isPriceLimitUp(rawT.open, rawT.preClose, limitRatio) &&
                (!Number.isFinite(rawT.low) || rawT.low >= rawT.open - 0.005)),
          }
        : null;

      let volMeta = { mode: "open_only", ratio: null };
      if (isLiveMode && rawT && candidate.watchAmountYi > 0 && rawT.amount > 0) {
        volMeta = {
          mode: "live_auction",
          ratio: rawT.amount / (candidate.watchAmountYi * 1e8),
        };
      } else if (!isLiveMode && rawT && candidate.watchPrevVol) {
        const r5m = await readFirst5mVolRatio(signalDate, candidate.code, candidate.watchPrevVol);
        if (r5m !== null) volMeta = { mode: "intraday_5m", ratio: r5m };
      }

      const basePool = basePoolMap.get(candidate.code) || { code: candidate.code, groups: union.groups, codes: [], codeToMatchedGroups: new Map() };
      const matched = matchCandidateToActiveTheme(candidate.code, activeThemesForDay, basePool);
      const activeScoredPool = matched.matched
        ? scorePoolBullBear(matched.pool.codes, activeWatchBullBearCtx.metricsByCode, matched.pool.codeToMatchedGroups, { minScore: 50, maxItems: 0 })
        : union;
      const activeCodes = matched.matched ? matched.pool.codes : basePool.codes;
      const relativeBears = (activeScoredPool.bears || []).length === 0
        ? selectRelativeBears(activeCodes, activeWatchBullBearCtx.metricsByCode, { excludeCode: candidate.code, minCount: 3 })
        : [];
      const focusMeta = matched.matched
        ? {
            focused: true,
            isNonMainline: false,
            mode: matched.theme.tier,
            label: matched.theme.name,
            matchReason: matched.matchReason,
            summary: matched.theme.summary || "",
            poolSize: activeScoredPool.poolSize,
          }
        : {
            focused: false,
            isNonMainline: true,
            mode: "non_mainline",
            label: null,
            matchReason: "none",
            poolSize: activeScoredPool.poolSize,
          };

      const scored = scoreBuyCandidate({
        candidate,
        tQuote,
        unionBulls: activeScoredPool.bulls,
        unionBears: activeScoredPool.bears,
        unionGroups: matched.matched ? matched.pool.groups : union.groups,
        unionPoolSize: activeScoredPool.poolSize,
        peerQuotesMap,
        t1Quote: t1QuotesMap.get(candidate.code) || null,
        volMeta,
        ratio: TOP_PERCENT_RATIO,
        relativeBears,
        focusMeta,
      });
      results.push(scored);
    }

    const sortDesc = (a, b) => b.totalScore - a.totalScore || (b.openPct ?? -99) - (a.openPct ?? -99);
    const gradeS = results.filter((r) => r.eligible && r.grade === "S").sort(sortDesc);
    const gradeA = results.filter((r) => r.eligible && r.grade === "A").sort(sortDesc);
    const gradeB = results.filter((r) => r.eligible && r.grade === "B").sort(sortDesc);
    const gradeC = results.filter((r) => r.eligible && r.grade === "C").sort(sortDesc);
    const filteredHighOpen = results.filter((r) => !r.eligible).sort(sortDesc);

    const resultPayload = {
      version: BUY_SCORE_VERSION,
      mode: isLiveMode ? "live" : "historical",
      watchDate,
      signalDate,
      t1Date: t1Parquet?.date || null,
      quoteTime,
      includeAllWatch,
      rules: {
        topPercentRatio: TOP_PERCENT_RATIO,
        minOpenPct: MIN_OPEN_PCT,
        maxOpenPct: MAX_OPEN_PCT,
        noBearScore: 6,
        weights: { bearRecovery: 30, bullResonance: 25, selfAuction: 25, watchBase: 20 },
        thresholds: { S: 80, A: 68, B: 55 },
      },
      summary: {
        watchCandidateCount: watchCandidates.length,
        eligibleCount: results.filter((r) => r.eligible).length,
        gradeSCount: gradeS.length,
        gradeACount: gradeA.length,
        gradeBCount: gradeB.length,
        gradeCCount: gradeC.length,
        skippedCount: filteredHighOpen.length,
      },
      buckets: isLiveMode ? [] : summarizeBacktestBuckets(results),
      activeThemes: activeThemesForDay.map((t) => ({
        id: t.id,
        name: t.name,
        tier: t.tier,
        source: t.source,
        triggeredCount: t.triggeredCodes.length,
        yesterdayCount: t.yesterdayCodes.length,
        pioneerCount: t.pioneerCodes.length,
        memberCount: t.memberCodes.length,
        summary: t.summary,
      })),
      aiAutoSummary,
      gradeS,
      gradeA,
      gradeB,
      gradeC,
      filteredHighOpen,
    };

    if (isLiveMode && saveSnapshot && !includeAllWatch) {
      const quoteDateCompact = String(quoteTime || "").slice(0, 8);
      const signalCompact = String(signalDate || "").replace(/-/g, "");
      if (forceSave || (quoteDateCompact && quoteDateCompact === signalCompact)) {
        const entry = await saveDailyBuySignalAtomic(signalDate, resultPayload, snapshotSource);
        return {
          ...resultPayload,
          savedSnapshot: true,
          snapshotSource,
          capturedAt: entry.capturedAt,
        };
      }
      return {
        ...resultPayload,
        savedSnapshot: false,
        skippedNonTradingDay: true,
      };
    }

    return resultPayload;
  });
}

/**
 * 多日历史回测（两步高速 DuckDB 批量查询，严防循环扫盘超时）
 */
const MAX_BACKTEST_TRADING_DAYS = 120;

export async function runMultiDayBuyBacktest({
  startDateParam = "",
  endDateParam = "",
  days = 15,
  includeAllWatch = false,
  skipAutoAiClassify = false,
} = {}) {
  const fullParquets = await listParquetFilesUpTo("9999-12-31", 1000);
  if (fullParquets.length < 25) {
    throw new Error("本地历史行情不足以支撑多日回测");
  }
  const availableMinDate = fullParquets[22]?.date || fullParquets[0].date;
  const availableMaxDate = fullParquets.at(-1).date;

  const cleanStart = /^\d{4}-\d{2}-\d{2}$/.test(String(startDateParam || "").trim())
    ? String(startDateParam).trim()
    : "";
  const cleanEnd = /^\d{4}-\d{2}-\d{2}$/.test(String(endDateParam || "").trim())
    ? String(endDateParam).trim()
    : availableMaxDate;

  let endIdx = -1;
  for (let i = fullParquets.length - 1; i >= 0; i -= 1) {
    if (fullParquets[i].date <= cleanEnd) { endIdx = i; break; }
  }
  if (endIdx < 22) {
    throw new Error(`截止日期 ${cleanEnd} 前可用交易日不足 23 个，无法回测`);
  }

  let clamped = false;
  let signalStartFullIdx;
  if (cleanStart && cleanStart <= fullParquets[endIdx].date) {
    let firstMatch = fullParquets.findIndex((p, i) => i >= 22 && i <= endIdx && p.date >= cleanStart);
    if (firstMatch < 0) firstMatch = endIdx;
    if (endIdx - firstMatch + 1 > MAX_BACKTEST_TRADING_DAYS) {
      signalStartFullIdx = endIdx - MAX_BACKTEST_TRADING_DAYS + 1;
      clamped = true;
    } else {
      signalStartFullIdx = firstMatch;
    }
  } else {
    const safeDays = Math.max(3, Math.min(MAX_BACKTEST_TRADING_DAYS, Math.round(Number(days) || 15)));
    signalStartFullIdx = Math.max(22, endIdx - safeDays + 1);
  }

  const sliceStartFullIdx = Math.max(0, signalStartFullIdx - 26);
  const allParquets = fullParquets.slice(sliceStartFullIdx, endIdx + 1);
  const selectedDays = endIdx - signalStartFullIdx + 1;
  const reqStartDate = fullParquets[signalStartFullIdx].date;
  const reqEndDate = fullParquets[endIdx].date;
  const latestFile = allParquets.at(-1);

  await resetBacktestPoolsToCleanBaseline({ force: false });
  const [latestSig, topicsSig, sectorSig, conceptSig] = await Promise.all([
    statSignature(latestFile.path),
    getPointInTimeTopicsSignature(reqEndDate < getTodayCstDate() ? reqEndDate : ""),
    statSignature(STOCK_SECTOR_MAP_PATH),
    statSignature(BACKTEST_CONCEPT_POOL_PATH),
    statSignature(MARKET_ACTIVE_THEMES_PATH),
  ]);
  const memoKey = `BT_ISOLATION_V${BACKTEST_BASELINE_VERSION}|${BUY_SCORE_VERSION}|${WATCH_SCORE_VERSION}|${BULL_BEAR_VERSION}|bt:${reqStartDate}:${reqEndDate}:${includeAllWatch ? 1 : 0}|${latestSig}|${topicsSig}|${sectorSig}|${conceptSig}`;
  const cached = backtestMemo.get(memoKey);
  if (cached) {
    touchMemo(backtestMemo, memoKey, cached, BACKTEST_LRU_LIMIT);
    return cached;
  }

  const report = await runDailyMarketTask(async () => {
    const [allBarsByCode, topicsData, sectorMapData, conceptRegistry] = await Promise.all([
      queryBarsViaDuckDb(allParquets.map((p) => p.path), null),
      readJsonMemo(BACKTEST_BASE_TOPICS_PATH, { version: 1, topics: [] }),
      readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      loadConceptRegistry(BACKTEST_CONCEPT_POOL_PATH),
    ]);

    const index = buildUnifiedSectorIndex(topicsData, sectorMapData, conceptRegistry);
    const { codeToTopics, codeToPrimaryHint } = buildTopicAndSectorHint(topicsData, sectorMapData);
    const nameMap = index.codeToName;

    // 构建 compactDate -> Map<code, bar> 索引
    const dateList = allParquets.map((p) => p);
    const dayBarMaps = new Map();
    const limitUpSets = new Map();
    for (const p of dateList) {
      dayBarMaps.set(p.compact, new Map());
      limitUpSets.set(p.compact, new Set());
    }
    for (const [code, rows] of allBarsByCode.entries()) {
      const name = nameMap.get(code) || code;
      const limitRatio = getLimitRatioPct(code, name, rows);
      for (const r of rows) {
        const m = dayBarMaps.get(r.date);
        if (m) m.set(code, r);
        if (isPriceLimitUp(r.close, r.preClose, limitRatio)) {
          limitUpSets.get(r.date)?.add(code);
        }
      }
    }

    // 确定回测信号日窗口
    const startIdx = Math.max(22, dateList.length - selectedDays);
    const signalIndices = [];
    for (let i = startIdx; i < dateList.length; i += 1) {
      signalIndices.push(i);
    }

    // 收集所有出现过的主板首板代码，一次性拉取长历史 + 流通股本
    const dayMainFirstBoards = new Map();
    const allCandidateCodes = new Set();
    const codesByWatchDate = new Map();
    const watchDatesForAuto = [];
    for (const idx of signalIndices) {
      const watchDateStr = dateList[idx - 1].date;
      const watchCompact = dateList[idx - 1].compact;
      const prev2Compact = dateList[idx - 2].compact;
      const watchLU = limitUpSets.get(watchCompact) || new Set();
      const prev2LU = limitUpSets.get(prev2Compact) || new Set();
      const mainFirst = [];
      for (const code of watchLU) {
        if (isMainBoardCode(code) && !prev2LU.has(code)) {
          mainFirst.push(code);
          allCandidateCodes.add(code);
        }
      }
      dayMainFirstBoards.set(idx, mainFirst);
      if (mainFirst.length > 0) {
        watchDatesForAuto.push(watchDateStr);
        codesByWatchDate.set(watchDateStr, mainFirst);
      }
    }

    // 1) 先一次性补齐并永久持久化缺失的历史同花顺涨停原因
    const thsDatesNeeded = [];
    for (const idx of signalIndices) {
      if (dateList[idx - 1]?.date) thsDatesNeeded.push(dateList[idx - 1].date);
    }
    const firstSigIdx = signalIndices[0] ?? 0;
    for (let k = Math.max(0, firstSigIdx - 16); k < firstSigIdx; k += 1) {
      if (dateList[k]?.date) thsDatesNeeded.push(dateList[k].date);
    }
    await ensureThsReasonsPersistedForDates(thsDatesNeeded, { maxFetch: 40 });

    // 2) 全自动 AI 归类与概念高相关成分同步（结果仅写入决策字典与静态概念缓存，绝不污染基准池和实盘库）
    let aiAutoSummary = null;
    let activeIndex = index;
    let activeCodeToTopics = codeToTopics;
    let activeCodeToPrimaryHint = codeToPrimaryHint;
    if (!skipAutoAiClassify && watchDatesForAuto.length > 0) {
      const maxStocks = selectedDays <= 45 ? 80 : 60;
      const autoRes = await runAutoAiClassify({
        dates: watchDatesForAuto,
        codesByDate: codesByWatchDate,
        onlyUnclassified: true,
        maxTotalStocks: maxStocks,
        targetPool: "backtest",
      }).catch((err) => ({
        newlyClassifiedCount: 0,
        syncedConcepts: [],
        createdRoots: [],
        createdSubGroups: [],
        quotaWarning: { level: "warn", code: "AUTO_CLASSIFY_ERROR", message: `回测自动 AI 归类跳过：${err.message}` },
        balanceInfo: null,
      }));
      aiAutoSummary = {
        newlyClassifiedCount: autoRes.newlyClassifiedCount || 0,
        syncedConceptCount: autoRes.syncedConcepts?.length || 0,
        createdRoots: autoRes.createdRoots || [],
        createdSubGroups: autoRes.createdSubGroups || [],
        quotaWarning: autoRes.quotaWarning || null,
        balanceInfo: autoRes.balanceInfo || null,
      };
      if (aiAutoSummary.newlyClassifiedCount > 0 || aiAutoSummary.syncedConceptCount > 0) {
        const freshTopicsRes = await loadPointInTimeTopics(latestFile.date, { mode: "backtest" });
        activeIndex = buildUnifiedSectorIndex(freshTopicsRes.topicsData, sectorMapData, freshTopicsRes.conceptRegistry);
        const freshHints = buildTopicAndSectorHint(freshTopicsRes.topicsData, sectorMapData);
        activeCodeToTopics = freshHints.codeToTopics;
        activeCodeToPrimaryHint = freshHints.codeToPrimaryHint;
      }
    }

    const [baseTopicsForPit, historyForPit, decisionsForPit, calForPit, btConceptPool] = await Promise.all([
      readJsonMemo(BACKTEST_BASE_TOPICS_PATH, { version: 1, topics: [] }),
      readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
      loadAiDecisions(),
      topicCalendar().catch(() => ({ days: [] })),
      loadConceptRegistry(BACKTEST_CONCEPT_POOL_PATH),
    ]);
    const sortedCalForPit = [...(calForPit.days || [])].sort();
    const pitDayCache = new Map();
    const getPitContextForDate = (d) => {
      if (!pitDayCache.has(d)) {
        const pit = buildPointInTimeTopics({
          topicsData: baseTopicsForPit,
          lifecycleStore: { version: 1, members: {} },
          historyStore: historyForPit,
          decisionsStore: decisionsForPit,
          tradingDays: sortedCalForPit,
          asOfDate: d,
          maxIdleTradingDays: 30,
          useRuleFallback: false,
        });
        const pitConcepts = buildEphemeralConceptRegistry(btConceptPool, pit.activatedConcepts);
        pitDayCache.set(d, {
          index: buildUnifiedSectorIndex(pit.topicsData, sectorMapData, pitConcepts),
          hints: buildTopicAndSectorHint(pit.topicsData, sectorMapData),
          pitConcepts,
        });
      }
      return pitDayCache.get(d);
    };

    // 3) 批量补齐每个观察日的全市场活跃主线（按日期永久缓存，每日仅 1 次全局 AI 归纳）
    const dailyActiveThemesMap = await ensureMarketActiveThemesForDates(watchDatesForAuto, {
      historyStore: historyForPit,
      tradingDays: sortedCalForPit,
      conceptRegistry: btConceptPool,
      maxFetch: 60,
    });

    const longStartIdx = Math.max(0, signalStartFullIdx - 65);
    const longParquets = fullParquets.slice(longStartIdx, endIdx + 1);
    const [longBarsByCode, circSharesMap] = await Promise.all([
      queryBarsViaDuckDb(longParquets.map((p) => p.path), [...allCandidateCodes]),
      getCircSharesMap([...allCandidateCodes]),
    ]);

    // 逐日回测
    const allRecords = [];
    const dailyStats = [];

    for (const idx of signalIndices) {
      const watchInfo = dateList[idx - 1];
      const signalInfo = dateList[idx];
      const t1Info = dateList[idx + 1] || null;
      const mainCodes = dayMainFirstBoards.get(idx) || [];
      if (!mainCodes.length) continue;

      const watchDayMap = dayBarMaps.get(watchInfo.compact) || new Map();
      const signalDayMap = dayBarMaps.get(signalInfo.compact) || new Map();
      const t1DayMap = t1Info ? (dayBarMaps.get(t1Info.compact) || new Map()) : new Map();

      // 仅对当日活跃首板涉及的点时并集池成员计算 T-1 多空指标（严格零未来函数）
      const dayPit = getPitContextForDate(watchInfo.date);
      const dayIndex = dayPit.index;
      const dayCodeToTopics = dayPit.hints.codeToTopics;
      const dayCodeToPrimaryHint = dayPit.hints.codeToPrimaryHint;
      const peerQuotesMap = buildPeerQuotesMapFromDaily(
        new Map(
          [...signalDayMap.entries()].map(([code, r]) => [
            code,
            {
              openPct: r.preClose > 0 ? ((r.open - r.preClose) / r.preClose) * 100 : null,
              pct: r.preClose > 0 ? ((r.close - r.preClose) / r.preClose) * 100 : null,
              close: r.close,
              preClose: r.preClose,
            },
          ]),
        ),
        nameMap,
      );
      const dayT1Themes = dailyActiveThemesMap.get(watchInfo.date) || [];
      const morningBursts = detectMorningBurstThemes({
        peerQuotesMap,
        conceptRegistry: dayPit.pitConcepts,
        nameMap,
      });
      const dayActiveThemes = buildDailyActiveThemePools({
        dailyThemes: dayT1Themes,
        morningBursts,
        conceptRegistry: dayPit.pitConcepts,
      });

      const activePoolMembers = new Set();
      const unionByCandidate = new Map();
      const matchedByCandidate = new Map();
      for (const code of mainCodes) {
        const pool = dayIndex.getStockUnionPool(code);
        const matched = matchCandidateToActiveTheme(code, dayActiveThemes, pool);
        unionByCandidate.set(code, pool);
        matchedByCandidate.set(code, matched);
        for (const mCode of (matched.matched ? matched.pool.codes : pool.codes)) activePoolMembers.add(mCode);
      }

      const watchMetricsByCode = new Map();
      for (const mCode of activePoolMembers) {
        if (!watchDayMap.has(mCode)) continue;
        const fullRows = allBarsByCode.get(mCode);
        if (!fullRows) continue;
        let endPos = -1;
        for (let k = fullRows.length - 1; k >= 0; k -= 1) {
          if (fullRows[k].date === watchInfo.compact) { endPos = k; break; }
          if (fullRows[k].date < watchInfo.compact) break;
        }
        if (endPos < 0) continue;
        const sliced = fullRows.slice(Math.max(0, endPos - 21), endPos + 1);
        const m = extractStockMetrics({
          code: mCode,
          name: nameMap.get(mCode) || mCode,
          rawBars: sliced,
        });
        if (m) watchMetricsByCode.set(mCode, m);
      }

      const dayRecords = [];
      for (const code of mainCodes) {
        const fullLong = longBarsByCode.get(code) || [];
        const slicedLong = fullLong.filter((r) => r.date <= watchInfo.compact);
        if (slicedLong.length < 40) continue;
        const shares = circSharesMap.get(code) ?? null;
        const bars = normalizeDailyBars(slicedLong, shares);
        const todayBar = bars.at(-1);
        const circMvYi = shares && todayBar?.close ? (shares * todayBar.close) / 1e8 : null;

        const pool = unionByCandidate.get(code);
        const matched = matchedByCandidate.get(code) || { matched: false, isNonMainline: true, matchReason: "none", theme: null, pool };
        const activePool = matched.matched ? matched.pool : pool;
        const scoredPool = scorePoolBullBear(activePool.codes, watchMetricsByCode, activePool.codeToMatchedGroups, {
          minScore: 50,
          maxItems: 0,
        });
        const relativeBears = (scoredPool.bears || []).length === 0
          ? selectRelativeBears(activePool.codes, watchMetricsByCode, { excludeCode: code, minCount: 3 })
          : [];
        const focusMeta = matched.matched
          ? {
              focused: true,
              isNonMainline: false,
              mode: matched.theme.tier,
              label: matched.theme.name,
              matchReason: matched.matchReason,
              summary: matched.theme.summary || "",
              poolSize: scoredPool.poolSize,
            }
          : {
              focused: false,
              isNonMainline: true,
              mode: "non_mainline",
              label: null,
              matchReason: "none",
              poolSize: scoredPool.poolSize,
            };

        const maxGroupLimitUps = Math.max(1, scoredPool.limitUpCount || 1);
        let bestLabel = "独立首板";
        if (activePool.groups.length > 0 && maxGroupLimitUps > 1) {
          bestLabel = activePool.groups.length === 1
            ? `${activePool.groups[0].type === "event" ? "事件" : activePool.groups[0].type === "sub_concept" ? "细分" : activePool.groups[0].type === "topic" ? "题材" : "产业"}「${activePool.groups[0].label}」${maxGroupLimitUps}涨停`
            : `并集(${activePool.groups.length}类) ${maxGroupLimitUps}涨停`;
        }

        const watchScored = scoreWatchCandidate({
          code,
          name: nameMap.get(code) || code,
          bars,
          circMvYi,
          sectorAssist: { maxGroupLimitUps, label: bestLabel },
        });
        if (!watchScored.eligible) continue;
        if (!includeAllWatch && watchScored.grade !== "A" && watchScored.grade !== "B") continue;

        const rawT = signalDayMap.get(code) || null;
        const limitRatio = getLimitRatioPct(code, nameMap.get(code) || code);
        const tQuote = rawT
          ? {
              open: rawT.open,
              preClose: rawT.preClose,
              close: rawT.close,
              high: rawT.high,
              low: rawT.low,
              openPct: rawT.preClose > 0 ? ((rawT.open - rawT.preClose) / rawT.preClose) * 100 : null,
              pct: rawT.preClose > 0 ? ((rawT.close - rawT.preClose) / rawT.preClose) * 100 : null,
              isOneWordUp:
                isPriceLimitUp(rawT.open, rawT.preClose, limitRatio) &&
                (!Number.isFinite(rawT.low) || rawT.low >= rawT.open - 0.005),
            }
          : null;

        const t1Raw = t1DayMap.get(code) || null;
        const buyScored = scoreBuyCandidate({
          candidate: {
            ...watchScored,
            topics: [...(dayCodeToTopics.get(code) || [])],
            sectorHint: dayCodeToPrimaryHint.get(code) || "",
          },
          tQuote,
          unionBulls: scoredPool.bulls,
          unionBears: scoredPool.bears,
          unionGroups: activePool.groups,
          unionPoolSize: scoredPool.poolSize,
          peerQuotesMap,
          t1Quote: t1Raw ? { open: t1Raw.open, high: t1Raw.high, close: t1Raw.close, preClose: t1Raw.preClose } : null,
          volMeta: { mode: "open_only", ratio: null },
          ratio: TOP_PERCENT_RATIO,
          relativeBears,
          focusMeta,
        });

        const record = {
          signalDate: signalInfo.date,
          watchDate: watchInfo.date,
          t1Date: t1Info?.date || null,
          code: buyScored.code,
          name: buyScored.name,
          eligible: buyScored.eligible,
          filterReason: buyScored.filterReason,
          grade: buyScored.grade,
          gradeLabel: buyScored.gradeLabel,
          totalScore: buyScored.totalScore,
          watchScore: buyScored.watchScore,
          watchBaseScore: buyScored.dimensions.watchBase?.score ?? null,
          openPct: buyScored.openPct,
          openPrice: buyScored.openPrice ?? null,
          topics: buyScored.topics || [],
          sectorHint: buyScored.sectorHint || "",
          bearScore: buyScored.dimensions.bearRecovery.score,
          bearDetail: buyScored.dimensions.bearRecovery.detail || "",
          noBearConsistency: buyScored.dimensions.bearRecovery.noBearConsistency,
          usingRelativeBears: Boolean(buyScored.dimensions.bearRecovery.usingRelativeBears),
          isNonMainline: Boolean(buyScored.isNonMainline),
          focusMeta: buyScored.sectorSnapshot?.focusMeta || null,
          bullScore: buyScored.dimensions.bullResonance.score,
          bullDetail: buyScored.dimensions.bullResonance.detail || "",
          selfScore: buyScored.dimensions.selfAuction.score,
          selfDetail: buyScored.dimensions.selfAuction.detail || "",
          bearAvgOpenPct: buyScored.dimensions.bearRecovery.avgOpenPct,
          bullAvgOpenPct: buyScored.dimensions.bullResonance.avgOpenPct,
          topBulls: (buyScored.sectorSnapshot?.topBulls || []).slice(0, 3).map((p) => ({
            code: p.code,
            name: p.name,
            yesterdayScore: p.yesterdayScore,
            openPct: p.openPct,
          })),
          topBears: (buyScored.sectorSnapshot?.topBears || []).slice(0, 3).map((p) => ({
            code: p.code,
            name: p.name,
            yesterdayScore: p.yesterdayScore,
            openPct: p.openPct,
          })),
          sectorGroups: (buyScored.sectorSnapshot?.groups || []).map((g) => g.label || g),
          penalties: buyScored.penalties,
          outcome: buyScored.outcome,
        };
        dayRecords.push(record);
        allRecords.push(record);
      }

      const daySA = dayRecords.filter((r) => r.eligible && (r.grade === "S" || r.grade === "A"));
      const dayElig = dayRecords.filter((r) => r.eligible);
      dailyStats.push({
        signalDate: signalInfo.date,
        watchDate: watchInfo.date,
        totalSignals: dayRecords.length,
        eligibleCount: dayElig.length,
        saCount: daySA.length,
        saPromoteCount: daySA.filter((r) => r.outcome?.promotedTo2Board).length,
        saAvgPnl: daySA.length
          ? Math.round((daySA.reduce((s, r) => s + (r.outcome?.openToClosePct || 0), 0) / daySA.length) * 100) / 100
          : null,
      });
    }

    allRecords.sort(
      (a, b) => b.signalDate.localeCompare(a.signalDate) || b.totalScore - a.totalScore,
    );

    return {
      version: BUY_SCORE_VERSION,
      mode: "backtest",
      days: signalIndices.length,
      startDate: dateList[signalIndices[0]]?.date || null,
      endDate: dateList[signalIndices.at(-1)]?.date || null,
      availableMinDate,
      availableMaxDate,
      maxTradingDays: MAX_BACKTEST_TRADING_DAYS,
      clamped,
      includeAllWatch,
      rules: {
        topPercentRatio: TOP_PERCENT_RATIO,
        minOpenPct: MIN_OPEN_PCT,
        maxOpenPct: MAX_OPEN_PCT,
        noBearScore: 6,
      },
      summary: {
        totalRecords: allRecords.length,
        eligibleRecords: allRecords.filter((r) => r.eligible).length,
        skippedRecords: allRecords.filter((r) => !r.eligible).length,
        saCount: allRecords.filter((r) => r.eligible && (r.grade === "S" || r.grade === "A")).length,
      },
      buckets: summarizeBacktestBuckets(allRecords),
      aiAutoSummary,
      dailyStats: dailyStats.reverse(),
      records: allRecords,
    };
  });

  touchMemo(backtestMemo, memoKey, report, BACKTEST_LRU_LIMIT);
  return report;
}
