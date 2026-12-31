import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { topicCalendar } from "./topic-calendar.js";
import { loadMarketBullBearContext } from "./sector-bull-bear-service.js";
import { getLimitRatioPct, isPriceLimitUp } from "./sector-bull-bear.js";
import { selectTopPercent, TOP_PERCENT_RATIO } from "./first-board-buy-score.js";
import {
  fetchTencentLiveQuotes,
  getTodayCstDate,
  listParquetFilesUpTo,
  queryBarsViaDuckDb,
} from "./first-board-buy-service.js";
import {
  analyzeIntradayExhaustion,
  detectMarketSession,
  evaluateHoldingExit,
  EXIT_MONITOR_VERSION,
} from "./exit-monitor-score.js";

const ROOT = process.cwd();
export const EXIT_HOLDINGS_PATH = path.join(ROOT, "data", "exit_monitor_holdings.json");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const RISK_CACHE_DIR = path.join(ROOT, "data", "risk_cache");

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toTencentSymbol(rawCode) {
  const code = normalizeCode(rawCode);
  if (code.startsWith("6") || code.startsWith("9")) return `sh${code}`;
  if (code.startsWith("4") || code.startsWith("8")) return `bj${code}`;
  return `sz${code}`;
}

const minuteSeriesCache = new Map();

export async function fetchTencentMinuteSeries(rawCode, expectedYmd = "") {
  const code = normalizeCode(rawCode);
  if (!/^\d{6}$/.test(code)) return null;
  const ymdClean = String(expectedYmd || "").replace(/\D/g, "");
  const cacheKey = `${code}:${ymdClean}`;
  const cached = minuteSeriesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.rows;
  }

  const sym = toTencentSymbol(code);
  const endpoints = [
    `https://ifzq.gtimg.cn/appstock/app/minute/query?code=${sym}`,
    `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${sym}`,
  ];
  let dataObj = null;
  for (const url of endpoints) {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    if (!res?.ok) continue;
    const json = await res.json().catch(() => null);
    const candidate = json?.data?.[sym]?.data;
    if (candidate && Array.isArray(candidate.data) && candidate.data.length > 0) {
      dataObj = candidate;
      break;
    }
  }
  if (!dataObj) return null;
  if (ymdClean && String(dataObj.date || "").replace(/\D/g, "") !== ymdClean) {
    return null;
  }
  const rawRows = Array.isArray(dataObj.data) ? dataObj.data : [];
  if (!rawRows.length) return null;

  let prevCumVol = 0;
  let prevCumAmt = 0;
  const rows = [];
  for (const line of rawRows) {
    const parts = String(line || "").trim().split(/\s+/);
    if (parts.length < 3) continue;
    const time = String(parts[0] || "").replace(/\D/g, "").slice(0, 4);
    if (!time || time.length < 4 || time > "1500") continue;
    const price = Number(parts[1]);
    const cumVol = Number(parts[2]);
    const cumAmt = parts.length >= 4 ? Number(parts[3]) : 0;
    if (!Number.isFinite(price) || price <= 0) continue;
    const safeVol = Number.isFinite(cumVol) && cumVol >= 0 ? cumVol : 0;
    const safeAmt = Number.isFinite(cumAmt) && cumAmt >= 0 ? cumAmt : 0;
    const minVol = Math.max(0, safeVol - prevCumVol);
    const minAmt = Math.max(0, safeAmt - prevCumAmt);
    prevCumVol = Math.max(prevCumVol, safeVol);
    prevCumAmt = Math.max(prevCumAmt, safeAmt);
    rows.push({ time, price, cumVol: safeVol, cumAmt: safeAmt, minVol, minAmt });
  }
  if (!rows.length) return null;
  const latestTime = rows[rows.length - 1].time;
  const ttlMs = latestTime >= "1500" ? 300_000 : 25_000;
  minuteSeriesCache.set(cacheKey, { rows, expiresAt: Date.now() + ttlMs });
  return rows;
}

export function readHoldings() {
  try {
    const raw = JSON.parse(readFileSync(EXIT_HOLDINGS_PATH, "utf8"));
    const list = Array.isArray(raw?.holdings) ? raw.holdings : [];
    return {
      version: 1,
      updatedAt: raw?.updatedAt || null,
      holdings: list
        .filter((h) => /^\d{6}$/.test(normalizeCode(h?.code)))
        .map((h) => ({
          code: normalizeCode(h.code),
          name: String(h.name || normalizeCode(h.code)).trim(),
          costPrice: safeNum(h.costPrice) && Number(h.costPrice) > 0 ? Number(h.costPrice) : null,
          buyDate: /^\d{4}-\d{2}-\d{2}$/.test(String(h.buyDate || "")) ? String(h.buyDate) : null,
          mode: h.mode === "trend" ? "trend" : "relay",
          stopLossPct: safeNum(h.stopLossPct) !== null ? -Math.abs(Number(h.stopLossPct)) : -5.0,
          note: String(h.note || "").trim().slice(0, 120),
          addedAt: h.addedAt || new Date().toISOString(),
          source: String(h.source || "manual"),
        })),
    };
  } catch (err) {
    if (err.code === "ENOENT") {
      return { version: 1, updatedAt: null, holdings: [] };
    }
    throw err;
  }
}

function writeHoldingsAtomic(holdings) {
  const next = {
    version: 1,
    updatedAt: new Date().toISOString(),
    holdings,
  };
  mkdirSync(path.dirname(EXIT_HOLDINGS_PATH), { recursive: true });
  if (existsSync(EXIT_HOLDINGS_PATH)) {
    copyFileSync(EXIT_HOLDINGS_PATH, `${EXIT_HOLDINGS_PATH}.backup`);
  }
  const tmp = `${EXIT_HOLDINGS_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  renameSync(tmp, EXIT_HOLDINGS_PATH);
  return next;
}

export function upsertHolding(payload = {}) {
  const code = normalizeCode(payload.code);
  if (!/^\d{6}$/.test(code)) throw new Error("股票代码无效，请输入 6 位代码");

  const store = readHoldings();
  const idx = store.holdings.findIndex((h) => h.code === code);
  const existing = idx >= 0 ? store.holdings[idx] : null;
  const cost = safeNum(payload.costPrice);
  const stopLoss = safeNum(payload.stopLossPct);

  const entry = {
    code,
    name: String(payload.name || existing?.name || code).trim(),
    costPrice: cost !== null && cost > 0 ? cost : (payload.costPrice === "" || payload.costPrice === null ? null : existing?.costPrice ?? null),
    buyDate: /^\d{4}-\d{2}-\d{2}$/.test(String(payload.buyDate || ""))
      ? String(payload.buyDate)
      : (existing?.buyDate || getTodayCstDate()),
    mode: payload.mode === "trend" ? "trend" : (payload.mode === "relay" ? "relay" : (existing?.mode || "relay")),
    stopLossPct: stopLoss !== null ? -Math.abs(stopLoss) : (existing?.stopLossPct ?? -5.0),
    note: payload.note !== undefined ? String(payload.note || "").trim().slice(0, 120) : (existing?.note || ""),
    addedAt: existing?.addedAt || new Date().toISOString(),
    source: existing?.source || String(payload.source || "manual"),
  };

  if (idx >= 0) store.holdings[idx] = entry;
  else store.holdings.unshift(entry);

  writeHoldingsAtomic(store.holdings);
  return entry;
}

export function removeHolding(rawCode) {
  const code = normalizeCode(rawCode);
  const store = readHoldings();
  const next = store.holdings.filter((h) => h.code !== code);
  if (next.length !== store.holdings.length) {
    writeHoldingsAtomic(next);
    return true;
  }
  return false;
}

export function importFromObservation() {
  let ct;
  try {
    ct = JSON.parse(readFileSync(CUSTOM_TOPICS_PATH, "utf8"));
  } catch {
    return { addedCount: 0, snapshotDate: null, foundCodes: [] };
  }
  const obsRoot = (ct?.topics || []).find((t) => t?.dynamic && String(t.title || "").trim() === "观察仓")
    || (ct?.topics || []).find((t) => t?.dynamic);
  if (!obsRoot) return { addedCount: 0, snapshotDate: null, foundCodes: [] };

  const snaps = obsRoot.dynamic?.snapshots || {};
  const dates = Object.keys(snaps).sort();
  if (!dates.length) return { addedCount: 0, snapshotDate: null, foundCodes: [] };

  const latestDate = dates.at(-1);
  const snap = snaps[latestDate];
  const found = new Map();

  const walk = (node, inBuyFolder) => {
    const title = String(node?.title || "").trim();
    const nextInBuy = inBuyFolder || (node?.node_type === "text" && title.includes("买入"));
    if (node?.node_type === "stock" && node.stock_code && nextInBuy) {
      const code = normalizeCode(node.stock_code);
      if (/^\d{6}$/.test(code) && !found.has(code)) {
        found.set(code, { code, name: title || code });
      }
    }
    for (const child of node?.children || []) walk(child, nextInBuy);
  };
  for (const child of snap?.children || []) walk(child, false);

  const store = readHoldings();
  const existingSet = new Set(store.holdings.map((h) => h.code));
  let addedCount = 0;
  for (const item of found.values()) {
    if (existingSet.has(item.code)) continue;
    store.holdings.unshift({
      code: item.code,
      name: item.name,
      costPrice: null,
      buyDate: latestDate,
      mode: "relay",
      stopLossPct: -5.0,
      note: `来自观察仓 ${latestDate} 买入股`,
      addedAt: new Date().toISOString(),
      source: "observation",
    });
    existingSet.add(item.code);
    addedCount += 1;
  }

  if (addedCount > 0) writeHoldingsAtomic(store.holdings);
  return { addedCount, snapshotDate: latestDate, foundCodes: [...found.keys()] };
}

function readRecentRiskEvents(code, refDate) {
  const filePath = path.join(RISK_CACHE_DIR, `${normalizeCode(code)}.json`);
  try {
    if (!existsSync(filePath)) return [];
    const data = JSON.parse(readFileSync(filePath, "utf8"));
    const events = Array.isArray(data?.events) ? data.events : [];
    const refMs = new Date(`${refDate}T23:59:59+08:00`).getTime();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    return events.filter((ev) => {
      const dStr = String(ev?.date || ev?.published_at || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dStr)) return true;
      const evMs = new Date(`${dStr}T00:00:00+08:00`).getTime();
      return Number.isFinite(evMs) && refMs - evMs <= sevenDaysMs && evMs <= refMs;
    });
  } catch {
    return [];
  }
}

function computeHistoryMetrics(bars = [], code = "", name = "") {
  if (!Array.isArray(bars) || !bars.length) return null;
  const sorted = [...bars].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const last = sorted.at(-1);
  const closes = sorted.map((b) => Number(b.close)).filter((v) => Number.isFinite(v) && v > 0);
  const ma5 = closes.length >= 5
    ? closes.slice(-5).reduce((s, v) => s + v, 0) / 5
    : null;
  const ma10 = closes.length >= 10
    ? closes.slice(-10).reduce((s, v) => s + v, 0) / 10
    : null;
  const limitRatio = getLimitRatioPct(code, name);
  const prevClose = Number(last.close);
  const prevPreClose = Number(last.preClose);
  const prevWasLimitUp = prevClose > 0 && prevPreClose > 0
    ? isPriceLimitUp(prevClose, prevPreClose, limitRatio)
    : false;
  return {
    date: last.date,
    prevClose,
    prevLow: Number(last.low) > 0 ? Number(last.low) : null,
    prevHigh: Number(last.high) > 0 ? Number(last.high) : null,
    prevPct: prevClose > 0 && prevPreClose > 0 ? ((prevClose - prevPreClose) / prevPreClose) * 100 : null,
    prevVol: Number(last.vol) > 0 ? Number(last.vol) : null,
    prevAmt: Number(last.amt) > 0 ? Number(last.amt) : null,
    prevWasLimitUp,
    ma5,
    ma10,
  };
}

function findPrevDate(targetDate, calDays, availableDates) {
  if (Array.isArray(calDays) && calDays.length > 0) {
    const sorted = [...calDays].sort();
    const idx = sorted.indexOf(targetDate);
    if (idx > 0) return sorted[idx - 1];
    const older = sorted.filter((d) => d < targetDate);
    if (older.length > 0) return older.at(-1);
  }
  return (availableDates || []).find((d) => d < targetDate) || null;
}

export async function evaluateExitMonitor({ dateParam = "" } = {}) {
  const store = readHoldings();
  const holdings = store.holdings;
  const todayCst = getTodayCstDate();

  const [parquetFiles, cal] = await Promise.all([
    listParquetFilesUpTo("9999-12-31", 60),
    topicCalendar().catch(() => ({ days: [] })),
  ]);
  const parquetByDate = new Map(parquetFiles.map((f) => [f.date, f.path]));
  const availableDates = parquetFiles.map((f) => f.date).sort((a, b) => b.localeCompare(a));

  const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam || "").trim())
    ? String(dateParam).trim()
    : "";

  let targetDate = requestedDate || todayCst;
  let isLive = !requestedDate || requestedDate === todayCst;

  // 若请求今日但还没有任何持仓股，直接返回空结果
  if (!holdings.length) {
    const fallbackDate = requestedDate || availableDates[0] || todayCst;
    const session = detectMarketSession(new Date(), Boolean(requestedDate && requestedDate < todayCst));
    return {
      version: EXIT_MONITOR_VERSION,
      date: fallbackDate,
      prevDate: findPrevDate(fallbackDate, cal.days, availableDates),
      isLive: false,
      session,
      quoteTime: null,
      availableDates,
      summary: { total: 0, redCount: 0, orangeCount: 0, greenCount: 0 },
      items: [],
    };
  }

  // 决定是否走实时行情：若为今日且抓到有效报价则实时，否则平滑回退到最新 Parquet 复盘
  let liveQuotesMap = new Map();
  let quoteTime = null;
  if (isLive) {
    const testLive = await fetchTencentLiveQuotes(holdings.map((h) => h.code)).catch(() => new Map());
    if (testLive.size > 0) {
      liveQuotesMap = testLive;
      for (const q of testLive.values()) {
        if (q.quoteTime && (!quoteTime || q.quoteTime > quoteTime)) quoteTime = q.quoteTime;
      }
      // 根据报价时间戳确认真实交易日期（避免周末/盘前把前日报价误标为今日）
      if (quoteTime && /^\d{8}/.test(quoteTime)) {
        const qDate = `${quoteTime.slice(0, 4)}-${quoteTime.slice(4, 6)}-${quoteTime.slice(6, 8)}`;
        if (qDate !== todayCst && !requestedDate) {
          targetDate = qDate;
          isLive = false;
        }
      }
    } else {
      isLive = false;
      targetDate = availableDates[0] || todayCst;
    }
  }

  if (!isLive && !parquetByDate.has(targetDate) && availableDates.length > 0) {
    targetDate = availableDates[0];
  }

  const prevDate = findPrevDate(targetDate, cal.days, availableDates) || availableDates.find((d) => d < targetDate) || null;
  const histFiles = parquetFiles
    .filter((f) => f.date <= (prevDate || targetDate))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-15);

  const heldCodes = holdings.map((h) => h.code);
  const shouldFetchMinutes = isLive || targetDate === todayCst;
  const expectedYmd = targetDate.replace(/-/g, "");

  const [bbCtx, histBarsByCode, minuteEntries] = await Promise.all([
    prevDate ? loadMarketBullBearContext(prevDate).catch(() => null) : Promise.resolve(null),
    histFiles.length ? queryBarsViaDuckDb(histFiles.map((f) => f.path), heldCodes).catch(() => new Map()) : Promise.resolve(new Map()),
    shouldFetchMinutes
      ? (async () => {
          const entries = [];
          for (let i = 0; i < heldCodes.length; i += 4) {
            const chunk = heldCodes.slice(i, i + 4);
            const res = await Promise.all(
              chunk.map(async (c) => [c, await fetchTencentMinuteSeries(c, expectedYmd).catch(() => null)]),
            );
            entries.push(...res);
          }
          return entries;
        })()
      : Promise.resolve([]),
  ]);
  const minuteMap = new Map(minuteEntries);

  // 收集所有持仓股纯题材并集前 30% 多空标杆代码
  const unionByCode = new Map();
  const peerCodes = new Set();
  for (const h of holdings) {
    if (!bbCtx) continue;
    const report = bbCtx.getStockUnionReport(h.code, { minScore: 50, maxItems: 0 });
    const topBullsRaw = selectTopPercent(report.bulls || [], TOP_PERCENT_RATIO);
    const topBearsRaw = selectTopPercent(report.bears || [], TOP_PERCENT_RATIO);
    unionByCode.set(h.code, {
      groups: report.groups || [],
      poolSize: report.poolSize || 0,
      topBullsRaw,
      topBearsRaw,
    });
    for (const p of topBullsRaw) peerCodes.add(normalizeCode(p.code));
    for (const p of topBearsRaw) peerCodes.add(normalizeCode(p.code));
  }

  // 拉取标杆股（以及历史模式下持仓股）当日报价
  const quotesMap = new Map(liveQuotesMap);
  if (isLive) {
    const missingPeers = [...peerCodes].filter((c) => !quotesMap.has(c));
    if (missingPeers.length > 0) {
      const peerLive = await fetchTencentLiveQuotes(missingPeers).catch(() => new Map());
      for (const [c, q] of peerLive.entries()) quotesMap.set(c, q);
    }
  } else {
    const targetParquet = parquetByDate.get(targetDate);
    if (targetParquet) {
      const allNeed = [...new Set([...heldCodes, ...peerCodes])];
      const dayBars = await queryBarsViaDuckDb([targetParquet], allNeed).catch(() => new Map());
      for (const [c, rows] of dayBars.entries()) {
        const bar = rows.at(-1);
        if (!bar) continue;
        const pc = Number(bar.preClose);
        const cl = Number(bar.close);
        const op = Number(bar.open);
        if (!(pc > 0 && cl > 0)) continue;
        quotesMap.set(c, {
          code: c,
          name: bbCtx?.index?.codeToName?.get(c) || c,
          open: op > 0 ? op : cl,
          preClose: pc,
          close: cl,
          high: Number(bar.high) > 0 ? Number(bar.high) : Math.max(op, cl),
          low: Number(bar.low) > 0 ? Number(bar.low) : Math.min(op, cl),
          vol: Number(bar.vol) || 0,
          amount: Number(bar.amt) || 0,
          openPct: op > 0 ? ((op - pc) / pc) * 100 : null,
          pct: ((cl - pc) / pc) * 100,
          limitRatio: getLimitRatioPct(c, bbCtx?.index?.codeToName?.get(c) || ""),
        });
      }
      quoteTime = `${targetDate} 15:00:00`;
    }
  }

  const session = detectMarketSession(quoteTime || new Date(), !isLive);
  const items = holdings.map((h) => {
    const quote = quotesMap.get(h.code) || null;
    const history = computeHistoryMetrics(histBarsByCode.get(h.code) || [], h.code, h.name);
    const union = unionByCode.get(h.code) || { groups: [], poolSize: 0, topBullsRaw: [], topBearsRaw: [] };
    const enrichPeer = (p) => {
      const pq = quotesMap.get(normalizeCode(p.code)) || null;
      return {
        code: normalizeCode(p.code),
        name: p.name || pq?.name || p.code,
        yesterdayScore: Number(p.totalScore) || 0,
        openPct: pq && Number.isFinite(Number(pq.openPct)) ? Math.round(Number(pq.openPct) * 100) / 100 : null,
        pct: pq && Number.isFinite(Number(pq.pct)) ? Math.round(Number(pq.pct) * 100) / 100 : null,
      };
    };
    const riskEvents = readRecentRiskEvents(h.code, targetDate);
    const minuteRows = minuteMap.get(h.code) || null;
    const intraday = minuteRows
      ? analyzeIntradayExhaustion(minuteRows, {
          preClose: quote?.preClose ?? history?.prevClose,
          limitRatio: quote?.limitRatio ?? getLimitRatioPct(h.code, h.name),
          prevAmt: history?.prevAmt,
        })
      : null;

    return {
      ...evaluateHoldingExit({
        holding: {
          ...h,
          name: h.name !== h.code ? h.name : (quote?.name || h.code),
        },
        quote,
        history,
        peers: {
          groups: union.groups,
          poolSize: union.poolSize,
          topBulls: union.topBullsRaw.map(enrichPeer),
          topBears: union.topBearsRaw.map(enrichPeer),
        },
        riskEvents,
        session,
        intraday,
      }),
      buyDate: h.buyDate,
      note: h.note,
      source: h.source,
    };
  });

  const severityOrder = { red: 0, orange: 1, green: 2 };
  items.sort((a, b) => {
    const sa = severityOrder[a.level] ?? 9;
    const sb = severityOrder[b.level] ?? 9;
    if (sa !== sb) return sa - sb;
    return (a.metrics?.pct ?? 0) - (b.metrics?.pct ?? 0);
  });

  return {
    version: EXIT_MONITOR_VERSION,
    date: targetDate,
    prevDate,
    isLive,
    session,
    quoteTime,
    availableDates,
    summary: {
      total: items.length,
      redCount: items.filter((i) => i.level === "red").length,
      orangeCount: items.filter((i) => i.level === "orange").length,
      greenCount: items.filter((i) => i.level === "green").length,
    },
    items,
  };
}
