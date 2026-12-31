import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { isMainBoardCode, normalizeDailyBars, scoreWatchCandidate } from "./first-board-watch-score.js";
import { loadMarketBullBearContext } from "./sector-bull-bear-service.js";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";
import { getPointInTimeTopicsSignature, loadPointInTimeTopics } from "./ai-auto-classify-service.js";
import { TOP_PERCENT_RATIO, selectTopPercent } from "./first-board-buy-score.js";
import { ensureIntraday5mBatch } from "./intraday5m.js";
import {
  buildTopicAndSectorHint,
  computeSingleDayBuyScore,
  fetchTencentLiveQuotes,
  getCircSharesMap,
  getTodayCstDate,
  listParquetFilesUpTo,
  loadDailyBuySignals,
  queryBarsViaDuckDb,
} from "./first-board-buy-service.js";
import {
  INTRADAY_SCORE_VERSION,
  MAX_INTRADAY_PCT,
  scoreIntradayCandidate,
} from "./first-board-intraday-score.js";

const ROOT = process.cwd();
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
export const INTRADAY_BUY_SIGNALS_PATH = path.join(ROOT, "data", "intraday_buy_signals.json");
const MAX_SAVED_DAYS = 20;
const MAX_TICKS_PER_DAY = 30;
const MAX_EVENTS_PER_DAY = 80;
const MAX_REPLAY_CACHE_ENTRIES = 16;

const MORNING_SLOTS = [
  "09:35", "09:40", "09:45", "09:50", "09:55", "10:00",
  "10:05", "10:10", "10:15", "10:20", "10:25", "10:30",
  "10:35", "10:40", "10:45", "10:50", "10:55", "11:00",
  "11:05", "11:10", "11:15", "11:20", "11:25", "11:30",
];

const historicalReplayCache = new Map();

function getReplayCache(key) {
  if (!historicalReplayCache.has(key)) return null;
  const val = historicalReplayCache.get(key);
  historicalReplayCache.delete(key);
  historicalReplayCache.set(key, val);
  return val;
}

function setReplayCache(key, val) {
  if (historicalReplayCache.has(key)) historicalReplayCache.delete(key);
  historicalReplayCache.set(key, val);
  while (historicalReplayCache.size > MAX_REPLAY_CACHE_ENTRIES) {
    const oldestKey = historicalReplayCache.keys().next().value;
    historicalReplayCache.delete(oldestKey);
  }
}

function roundNum(val, digits = 2) {
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  const factor = 10 ** digits;
  return Math.round(num * factor) / factor;
}

/**
 * 估算截至当前节点的累计成交额（元）：
 *  1) 优先直接累加 barsUpTo 中的 amount；
 *  2) 其次若已知当日全天成交额 dailyAmt 与全天 bar 成交量总和 totalBarVol，按成交量占比分摊（免疫新浪股/腾讯手单位差异）；
 *  3) 兜底使用典型价 (H+L+C)/3 × vol × 单位系数估算。
 */
export function estimateCumulativeAmount({ barsUpTo = [], totalBarVol = 0, dailyAmt = 0, source = "" } = {}) {
  if (!Array.isArray(barsUpTo) || barsUpTo.length === 0) return 0;
  let hasAmount = false;
  let sumAmount = 0;
  let cumVol = 0;
  for (const b of barsUpTo) {
    const a = Number(b?.amount);
    if (Number.isFinite(a) && a > 0) {
      hasAmount = true;
      sumAmount += a;
    }
    const v = Number(b?.volume);
    if (Number.isFinite(v) && v > 0) cumVol += v;
  }
  if (hasAmount) return sumAmount;

  const amtNum = Number(dailyAmt);
  const totVolNum = Number(totalBarVol);
  if (Number.isFinite(amtNum) && amtNum > 0 && Number.isFinite(totVolNum) && totVolNum > 0 && cumVol > 0) {
    return (cumVol / totVolNum) * amtNum;
  }

  const unitMultiplier = String(source || "").toLowerCase().includes("sina") ? 1 : 100;
  let est = 0;
  for (const b of barsUpTo) {
    const h = Number(b?.high);
    const l = Number(b?.low);
    const c = Number(b?.close);
    const v = Number(b?.volume);
    if (!Number.isFinite(v) || v <= 0) continue;
    const typical = Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c)
      ? (h + l + c) / 3
      : Number.isFinite(c) ? c : 0;
    if (typical > 0) est += typical * v * unitMultiplier;
  }
  return est;
}

export async function loadIntradayBuySignals() {
  return readJsonMemo(INTRADAY_BUY_SIGNALS_PATH, { version: 1, updatedAt: null, byDate: {} });
}

function saveIntradayBuySignalsAtomic(store) {
  mkdirSync(path.dirname(INTRADAY_BUY_SIGNALS_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(INTRADAY_BUY_SIGNALS_PATH), ".intraday_buy_signals.writing.json");
  writeFileSync(stagePath, JSON.stringify(store), "utf8");
  renameSync(stagePath, INTRADAY_BUY_SIGNALS_PATH);
  invalidateJsonMemo(INTRADAY_BUY_SIGNALS_PATH);
}

function calcMorningElapsedMinutes(quoteTime) {
  const s = String(quoteTime || "");
  if (s.length < 12) return 30;
  const hh = Number(s.slice(8, 10));
  const mm = Number(s.slice(10, 12));
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 30;
  const totalMin = hh * 60 + mm;
  const startMin = 9 * 60 + 30;
  const morningEnd = 11 * 60 + 30;
  if (totalMin <= startMin) return 5;
  if (totalMin >= morningEnd) return 120;
  return totalMin - startMin;
}

function slotToElapsedMinutes(slot) {
  const [hh, mm] = String(slot || "").split(":").map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 30;
  return Math.max(5, Math.min(120, hh * 60 + mm - (9 * 60 + 30)));
}

function formatTimeLabel(quoteTime, fallbackIso) {
  const s = String(quoteTime || "");
  if (s.length >= 12) return `${s.slice(8, 10)}:${s.slice(10, 12)}`;
  if (fallbackIso) {
    try {
      return new Date(fallbackIso).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    } catch {}
  }
  return "";
}

function buildBaselineMap(buyPayload) {
  const map = new Map();
  if (!buyPayload) return map;
  for (const list of [buyPayload.gradeS, buyPayload.gradeA, buyPayload.gradeB, buyPayload.gradeC, buyPayload.filteredHighOpen]) {
    for (const item of list || []) {
      const code = normalizeCode(item?.code);
      if (code) map.set(code, item);
    }
  }
  return map;
}

function formatSlotOutcome(baseOutcome, entryPrice, closePrice) {
  if (!baseOutcome && !(Number.isFinite(entryPrice) && entryPrice > 0 && Number.isFinite(closePrice) && closePrice > 0)) {
    return null;
  }
  const entryToClosePct = Number.isFinite(entryPrice) && entryPrice > 0 && Number.isFinite(closePrice) && closePrice > 0
    ? roundNum(((closePrice - entryPrice) / entryPrice) * 100, 2)
    : null;
  return {
    ...(baseOutcome || {}),
    entryToClosePct,
  };
}

function buildReplayResponse(bundle, requestedDate, timeParam = "") {
  const availableTimes = bundle.availableTimes || [];
  const cleanTime = /^\d{2}:\d{2}$/.test(String(timeParam || "").trim()) ? String(timeParam).trim() : "";
  const selectedTime = (cleanTime && bundle.snapshotsByTime[cleanTime])
    ? cleanTime
    : (availableTimes.at(-1) || "");
  const snap = selectedTime ? bundle.snapshotsByTime[selectedTime] : null;
  const dateFallback = Boolean(requestedDate && requestedDate !== bundle.signalDate);

  return {
    version: INTRADAY_SCORE_VERSION,
    mode: "history_replay",
    requestedDate: requestedDate || bundle.signalDate,
    dateFallback,
    watchDate: bundle.watchDate,
    signalDate: bundle.signalDate,
    quoteTime: selectedTime ? `${bundle.signalDate.replace(/-/g, "")}${selectedTime.replace(":", "")}00` : null,
    timeLabel: selectedTime,
    selectedTime,
    availableTimes,
    checkedAt: bundle.checkedAt,
    source: "history_5m",
    hasBaseline0930: bundle.hasBaseline0930,
    includeAllWatch: bundle.includeAllWatch,
    tradingMinutesElapsed: selectedTime ? slotToElapsedMinutes(selectedTime) : 0,
    dataUnavailable: Boolean(bundle.dataUnavailable),
    unavailableReason: bundle.unavailableReason || "",
    dataStats: bundle.dataStats || null,
    rules: {
      maxIntradayPct: MAX_INTRADAY_PCT,
      topPercentRatio: TOP_PERCENT_RATIO,
      window: "历史早盘 09:35~11:30（5分钟回放）",
    },
    summary: snap ? snap.summary : {
      watchCandidateCount: bundle.watchCandidateCount || 0,
      eligibleCount: 0,
      gradeSCount: 0,
      gradeACount: 0,
      gradeBCount: 0,
      gradeCCount: 0,
      trackedCount: 0,
      newSignalCount: 0,
    },
    gradeS: snap ? snap.gradeS : [],
    gradeA: snap ? snap.gradeA : [],
    gradeB: snap ? snap.gradeB : [],
    gradeC: snap ? snap.gradeC : [],
    trackedOverLimit: snap ? snap.trackedOverLimit : [],
    savedSnapshot: false,
    events: bundle.events || [],
    ticks: bundle.ticks || [],
    newlyTriggered: [],
    tickCount: (bundle.ticks || []).length,
  };
}

export async function runHistoricalIntradayReplay({
  requestedDate = "",
  signalDate,
  includeAllWatch = false,
  timeParam = "",
  refresh = false,
} = {}) {
  const topicsSig = await getPointInTimeTopicsSignature(signalDate);
  const cacheKey = `${signalDate}|${includeAllWatch ? 1 : 0}|${topicsSig}|${INTRADAY_SCORE_VERSION}`;
  if (!refresh) {
    const cached = getReplayCache(cacheKey);
    if (cached) return buildReplayResponse(cached, requestedDate, timeParam);
  }

  return runDailyMarketTask(async () => {
    if (!refresh) {
      const cached = getReplayCache(cacheKey);
      if (cached) return buildReplayResponse(cached, requestedDate, timeParam);
    }

    const parquets = await listParquetFilesUpTo(signalDate, 68);
    if (parquets.length < 2) {
      throw new Error(`日期 ${signalDate} 缺少前一日观察池 Parquet 文件`);
    }
    const signalFile = parquets.at(-1);
    const resolvedSignalDate = signalFile.date;
    const prevParquets = parquets.slice(0, -1);
    const watchDate = prevParquets.at(-1).date;
    const prev2Date = prevParquets.length >= 2 ? prevParquets[prevParquets.length - 2].date : null;
    const watchParquets = prevParquets.slice(-65);

    const [buyBaselinePayload, watchDaily, prev2Daily, pitTopicsRes, sectorMapData, watchBullBearCtx] = await Promise.all([
      computeSingleDayBuyScore({ dateParam: resolvedSignalDate, mode: "history", includeAllWatch }).catch(() => null),
      loadDailyMarket(watchDate, { localOnly: true }),
      prev2Date ? loadDailyMarket(prev2Date, { localOnly: true }) : Promise.resolve(null),
      loadPointInTimeTopics(watchDate),
      readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      loadMarketBullBearContext(watchDate),
    ]);

    if (watchDaily?.error) throw new Error(watchDaily.error);
    const baselineMap = buildBaselineMap(buyBaselinePayload);
    const { codeToTopics, codeToPrimaryHint } = buildTopicAndSectorHint(pitTopicsRes.topicsData, sectorMapData);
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

    const [barsByCode, circSharesMap] = await Promise.all([
      queryBarsViaDuckDb(watchParquets.map((p) => p.path), mainCodes),
      getCircSharesMap(mainCodes),
    ]);

    const watchCandidates = [];
    const peerCodeSet = new Set(mainCodes);
    const unionReportMap = new Map();
    const memberNameMap = new Map();

    for (const s of watchMainFirstBoards) {
      const code = normalizeCode(s.code);
      const name = String(s.name || "").trim() || code;
      memberNameMap.set(code, name);
      const shares = circSharesMap.get(code) ?? null;
      const bars = normalizeDailyBars(barsByCode.get(code) || [], shares);
      const todayBar = bars.at(-1);
      const circMvYi = shares && todayBar?.close ? (shares * todayBar.close) / 1e8 : null;

      const union = watchBullBearCtx.getStockUnionReport(code, { minScore: 50, maxItems: 0 });
      unionReportMap.set(code, union);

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
      if (!includeAllWatch && (!scored.eligible || (scored.grade !== "A" && scored.grade !== "B"))) continue;
      if (includeAllWatch && !scored.eligible) continue;

      watchCandidates.push({
        ...scored,
        topics: [...(codeToTopics.get(code) || [])],
        sectorHint: codeToPrimaryHint.get(code) || "",
        watchAmountYi: Number((Number(s.amount || 0) / 1e8).toFixed(2)),
      });

      for (const b of selectTopPercent(union.bears, TOP_PERCENT_RATIO)) {
        peerCodeSet.add(b.code);
        if (!memberNameMap.has(b.code) && b.name) memberNameMap.set(b.code, b.name);
      }
      for (const b of selectTopPercent(union.bulls, TOP_PERCENT_RATIO)) {
        peerCodeSet.add(b.code);
        if (!memberNameMap.has(b.code) && b.name) memberNameMap.set(b.code, b.name);
      }
    }

    const peerCodes = [...peerCodeSet];
    const [signalBarsMap, intradayBatch] = await Promise.all([
      queryBarsViaDuckDb([signalFile.path], peerCodes),
      ensureIntraday5mBatch({
        date: resolvedSignalDate,
        members: peerCodes.map((code) => ({ code, name: memberNameMap.get(code) || code })),
        concurrency: 8,
      }),
    ]);

    const preparedByCode = new Map();
    let cachedCount = 0;
    let candidateWithBarsCount = 0;
    let peerWithBarsCount = 0;
    const candidateCodeSet = new Set(watchCandidates.map((c) => c.code));

    for (const code of peerCodes) {
      const rec = intradayBatch.get(code);
      if (rec?.cached) cachedCount += 1;
      const bars = Array.isArray(rec?.bars) ? rec.bars : [];
      const dailyBar = (signalBarsMap.get(code) || []).at(-1) || null;
      const preClose = Number(dailyBar?.preClose);
      const dailyAmt = Number(dailyBar?.amt);
      const dailyClose = Number(dailyBar?.close);
      if (bars.length > 0) {
        peerWithBarsCount += 1;
        if (candidateCodeSet.has(code)) candidateWithBarsCount += 1;
      }
      const totalBarVol = bars.reduce((sum, b) => sum + (Number.isFinite(Number(b?.volume)) ? Number(b.volume) : 0), 0);
      preparedByCode.set(code, {
        bars,
        source: rec?.source || "",
        preClose: Number.isFinite(preClose) && preClose > 0 ? preClose : null,
        dailyAmt: Number.isFinite(dailyAmt) && dailyAmt > 0 ? dailyAmt : 0,
        dailyClose: Number.isFinite(dailyClose) && dailyClose > 0 ? dailyClose : null,
        totalBarVol,
      });
    }

    const checkedAt = new Date().toISOString();
    const dataStats = {
      candidateTotal: watchCandidates.length,
      candidateWithBars: candidateWithBarsCount,
      peerTotal: peerCodes.length,
      peerWithBars: peerWithBarsCount,
      cachedFiles: cachedCount,
    };

    if (watchCandidates.length > 0 && candidateWithBarsCount === 0) {
      const unavailableBundle = {
        watchDate,
        signalDate: resolvedSignalDate,
        checkedAt,
        hasBaseline0930: baselineMap.size > 0,
        includeAllWatch,
        watchCandidateCount: watchCandidates.length,
        dataUnavailable: true,
        unavailableReason: `日期 ${resolvedSignalDate} 暂无可用的 5 分钟 K 线数据（免费数据源目前支持近约 100 个交易日，约 2026-07-29 至今）。`,
        dataStats,
        availableTimes: [],
        snapshotsByTime: {},
        events: [],
        ticks: [],
      };
      setReplayCache(cacheKey, unavailableBundle);
      return buildReplayResponse(unavailableBundle, requestedDate, timeParam);
    }

    const snapshotsByTime = {};
    const availableTimes = [];
    const ticks = [];
    const events = [];
    const seenEventIds = new Set();
    const sortDesc = (a, b) => b.totalScore - a.totalScore || (b.deltaFromOpen ?? -99) - (a.deltaFromOpen ?? -99);

    for (const slot of MORNING_SLOTS) {
      const tradingMinutesElapsed = slotToElapsedMinutes(slot);
      const quoteByCode = new Map();
      const peerQuotesMap = new Map();

      for (const code of peerCodes) {
        const prep = preparedByCode.get(code);
        if (!prep || prep.bars.length === 0) continue;
        const barsUpTo = prep.bars.filter((b) => String(b?.time || "").slice(11, 16) <= slot);
        if (barsUpTo.length === 0) continue;

        const firstBar = barsUpTo[0];
        const lastBar = barsUpTo[barsUpTo.length - 1];
        const open = Number(firstBar?.open);
        const close = Number(lastBar?.close);
        if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;

        const preClose = prep.preClose || open;
        if (!Number.isFinite(preClose) || preClose <= 0) continue;

        let high = close;
        let low = close;
        for (const b of barsUpTo) {
          const bh = Number(b?.high);
          const bl = Number(b?.low);
          if (Number.isFinite(bh) && bh > high) high = bh;
          if (Number.isFinite(bl) && bl > 0 && bl < low) low = bl;
        }
        const openPct = ((open - preClose) / preClose) * 100;
        const pct = ((close - preClose) / preClose) * 100;
        const amount = estimateCumulativeAmount({
          barsUpTo,
          totalBarVol: prep.totalBarVol,
          dailyAmt: prep.dailyAmt,
          source: prep.source,
        });

        quoteByCode.set(code, { open, preClose, close, high, low, openPct, pct, amount });
        peerQuotesMap.set(code, { openPct, pct, close, preClose });
      }

      const results = watchCandidates.map((candidate) => {
        const union = unionReportMap.get(candidate.code);
        const baseItem = baselineMap.get(candidate.code) || null;
        const prep = preparedByCode.get(candidate.code);
        const liveQuote = quoteByCode.get(candidate.code) || null;
        const scored = scoreIntradayCandidate({
          candidate,
          liveQuote,
          unionBulls: union.bulls,
          unionBears: union.bears,
          unionGroups: union.groups,
          unionPoolSize: union.poolSize,
          peerQuotesMap,
          baselineItem: baseItem,
          tradingMinutesElapsed,
          ratio: TOP_PERCENT_RATIO,
        });
        return {
          ...scored,
          outcome: formatSlotOutcome(baseItem?.outcome || null, liveQuote?.close ?? null, prep?.dailyClose ?? null),
        };
      });

      const gradeS = results.filter((r) => r.eligible && r.grade === "S").sort(sortDesc);
      const gradeA = results.filter((r) => r.eligible && r.grade === "A").sort(sortDesc);
      const gradeB = results.filter((r) => r.eligible && r.grade === "B").sort(sortDesc);
      const gradeC = results.filter((r) => r.eligible && r.grade === "C").sort(sortDesc);
      const trackedOverLimit = results.filter((r) => !r.eligible).sort(sortDesc);

      let slotNewCount = 0;
      for (const item of [...gradeS, ...gradeA]) {
        if (!item.isNewSignal) continue;
        const eventId = `${resolvedSignalDate}|${item.code}|${item.grade}`;
        if (seenEventIds.has(eventId)) continue;
        seenEventIds.add(eventId);
        slotNewCount += 1;
        events.push({
          eventId,
          date: resolvedSignalDate,
          timeLabel: slot,
          detectedAt: checkedAt,
          code: item.code,
          name: item.name,
          grade: item.grade,
          gradeLabel: item.gradeLabel,
          totalScore: item.totalScore,
          baselineScore: item.baselineScore,
          baselineGrade: item.baselineGrade,
          deltaFromOpen: item.deltaFromOpen,
          pct: item.pct,
          openPct: item.openPct,
          summary: item.signalSummary,
          outcome: item.outcome,
        });
      }

      availableTimes.push(slot);
      ticks.push({
        timeLabel: slot,
        checkedAt,
        gradeSCount: gradeS.length,
        gradeACount: gradeA.length,
        gradeBCount: gradeB.length,
        newCount: slotNewCount,
      });
      snapshotsByTime[slot] = {
        summary: {
          watchCandidateCount: watchCandidates.length,
          eligibleCount: results.filter((r) => r.eligible).length,
          gradeSCount: gradeS.length,
          gradeACount: gradeA.length,
          gradeBCount: gradeB.length,
          gradeCCount: gradeC.length,
          trackedCount: trackedOverLimit.length,
          newSignalCount: slotNewCount,
        },
        gradeS,
        gradeA,
        gradeB,
        gradeC,
        trackedOverLimit,
      };
    }

    const bundle = {
      watchDate,
      signalDate: resolvedSignalDate,
      checkedAt,
      hasBaseline0930: baselineMap.size > 0,
      includeAllWatch,
      watchCandidateCount: watchCandidates.length,
      dataUnavailable: false,
      unavailableReason: "",
      dataStats,
      availableTimes,
      snapshotsByTime,
      events,
      ticks,
    };
    setReplayCache(cacheKey, bundle);
    return buildReplayResponse(bundle, requestedDate, timeParam);
  });
}

export async function runIntradayMonitorTick({
  save = false,
  forceSave = false,
  source = "scheduled_5m",
  includeAllWatch = false,
} = {}) {
  return runDailyMarketTask(async () => {
    const todayCst = getTodayCstDate();
    const allParquets = await listParquetFilesUpTo("9999-12-31", 120);
    const prevParquets = allParquets.filter((p) => p.date < todayCst);
    if (!prevParquets.length) {
      throw new Error("缺少昨日观察池行情 Parquet 文件");
    }
    const watchDate = prevParquets.at(-1).date;
    const prev2Date = prevParquets.length >= 2 ? prevParquets[prevParquets.length - 2].date : null;
    const watchParquets = prevParquets.slice(-65);

    const [watchDaily, prev2Daily, pitTopicsRes, sectorMapData, watchBullBearCtx, dailyBuyStore, intradayStore] = await Promise.all([
      loadDailyMarket(watchDate, { localOnly: true }),
      prev2Date ? loadDailyMarket(prev2Date, { localOnly: true }) : Promise.resolve(null),
      loadPointInTimeTopics(watchDate),
      readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      loadMarketBullBearContext(watchDate),
      loadDailyBuySignals(),
      loadIntradayBuySignals(),
    ]);

    if (watchDaily?.error) throw new Error(watchDaily.error);
    const { codeToTopics, codeToPrimaryHint } = buildTopicAndSectorHint(pitTopicsRes.topicsData, sectorMapData);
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

    const [barsByCode, circSharesMap] = await Promise.all([
      queryBarsViaDuckDb(watchParquets.map((p) => p.path), mainCodes),
      getCircSharesMap(mainCodes),
    ]);

    const watchCandidates = [];
    const peerCodeSet = new Set(mainCodes);
    const unionReportMap = new Map();

    for (const s of watchMainFirstBoards) {
      const code = normalizeCode(s.code);
      const name = String(s.name || "").trim() || code;
      const shares = circSharesMap.get(code) ?? null;
      const bars = normalizeDailyBars(barsByCode.get(code) || [], shares);
      const todayBar = bars.at(-1);
      const circMvYi = shares && todayBar?.close ? (shares * todayBar.close) / 1e8 : null;

      const union = watchBullBearCtx.getStockUnionReport(code, { minScore: 50, maxItems: 0 });
      unionReportMap.set(code, union);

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
      if (!includeAllWatch && (!scored.eligible || (scored.grade !== "A" && scored.grade !== "B"))) continue;
      if (includeAllWatch && !scored.eligible) continue;

      watchCandidates.push({
        ...scored,
        topics: [...(codeToTopics.get(code) || [])],
        sectorHint: codeToPrimaryHint.get(code) || "",
        watchAmountYi: Number((Number(s.amount || 0) / 1e8).toFixed(2)),
      });

      for (const b of selectTopPercent(union.bears, TOP_PERCENT_RATIO)) peerCodeSet.add(b.code);
      for (const b of selectTopPercent(union.bulls, TOP_PERCENT_RATIO)) peerCodeSet.add(b.code);
    }

    const liveMap = await fetchTencentLiveQuotes([...peerCodeSet]);
    let quoteTime = null;
    const peerQuotesMap = new Map();
    for (const [code, q] of liveMap.entries()) {
      if (q.quoteTime && (!quoteTime || q.quoteTime > quoteTime)) quoteTime = q.quoteTime;
      peerQuotesMap.set(code, {
        openPct: q.openPct,
        pct: q.pct,
        close: q.close,
        preClose: q.preClose,
        limitRatio: q.limitRatio,
      });
    }

    const baselineMap = buildBaselineMap(dailyBuyStore.byDate?.[todayCst]?.payload);
    const tradingMinutesElapsed = calcMorningElapsedMinutes(quoteTime);
    const checkedAt = new Date().toISOString();
    const timeLabel = formatTimeLabel(quoteTime, checkedAt);

    const results = watchCandidates.map((candidate) => {
      const union = unionReportMap.get(candidate.code);
      return scoreIntradayCandidate({
        candidate,
        liveQuote: liveMap.get(candidate.code) || null,
        unionBulls: union.bulls,
        unionBears: union.bears,
        unionGroups: union.groups,
        unionPoolSize: union.poolSize,
        peerQuotesMap,
        baselineItem: baselineMap.get(candidate.code) || null,
        tradingMinutesElapsed,
        ratio: TOP_PERCENT_RATIO,
      });
    });

    const sortDesc = (a, b) => b.totalScore - a.totalScore || (b.deltaFromOpen ?? -99) - (a.deltaFromOpen ?? -99);
    const gradeS = results.filter((r) => r.eligible && r.grade === "S").sort(sortDesc);
    const gradeA = results.filter((r) => r.eligible && r.grade === "A").sort(sortDesc);
    const gradeB = results.filter((r) => r.eligible && r.grade === "B").sort(sortDesc);
    const gradeC = results.filter((r) => r.eligible && r.grade === "C").sort(sortDesc);
    const trackedOverLimit = results.filter((r) => !r.eligible).sort(sortDesc);

    const prevDay = intradayStore.byDate?.[todayCst] || { events: [], ticks: [] };
    const existingEvents = Array.isArray(prevDay.events) ? [...prevDay.events] : [];
    const seenEventIds = new Set(existingEvents.map((e) => e.eventId));
    const newlyTriggered = [];

    for (const item of [...gradeS, ...gradeA]) {
      if (!item.isNewSignal) continue;
      const eventId = `${todayCst}|${item.code}|${item.grade}`;
      if (seenEventIds.has(eventId)) continue;
      seenEventIds.add(eventId);
      const ev = {
        eventId,
        date: todayCst,
        timeLabel,
        detectedAt: checkedAt,
        code: item.code,
        name: item.name,
        grade: item.grade,
        gradeLabel: item.gradeLabel,
        totalScore: item.totalScore,
        baselineScore: item.baselineScore,
        baselineGrade: item.baselineGrade,
        deltaFromOpen: item.deltaFromOpen,
        pct: item.pct,
        openPct: item.openPct,
        summary: item.signalSummary,
      };
      newlyTriggered.push(ev);
    }

    const latestPayload = {
      version: INTRADAY_SCORE_VERSION,
      mode: "live",
      watchDate,
      signalDate: todayCst,
      quoteTime,
      timeLabel,
      checkedAt,
      source,
      hasBaseline0930: baselineMap.size > 0,
      includeAllWatch,
      tradingMinutesElapsed,
      rules: {
        maxIntradayPct: MAX_INTRADAY_PCT,
        topPercentRatio: TOP_PERCENT_RATIO,
        window: "09:35~11:30 每5分钟",
      },
      summary: {
        watchCandidateCount: watchCandidates.length,
        eligibleCount: results.filter((r) => r.eligible).length,
        gradeSCount: gradeS.length,
        gradeACount: gradeA.length,
        gradeBCount: gradeB.length,
        gradeCCount: gradeC.length,
        trackedCount: trackedOverLimit.length,
        newSignalCount: newlyTriggered.length,
      },
      gradeS,
      gradeA,
      gradeB,
      gradeC,
      trackedOverLimit,
    };

    const quoteDateCompact = String(quoteTime || "").slice(0, 8);
    const signalCompact = todayCst.replace(/-/g, "");
    const isSameTradingDay = quoteDateCompact && quoteDateCompact === signalCompact;

    if (save && !includeAllWatch && (forceSave || isSameTradingDay)) {
      const mergedEvents = [...newlyTriggered, ...existingEvents].slice(0, MAX_EVENTS_PER_DAY);
      const ticks = [
        ...(Array.isArray(prevDay.ticks) ? prevDay.ticks : []).filter((t) => t.timeLabel !== timeLabel),
        {
          timeLabel,
          checkedAt,
          gradeSCount: gradeS.length,
          gradeACount: gradeA.length,
          gradeBCount: gradeB.length,
          newCount: newlyTriggered.length,
        },
      ].slice(-MAX_TICKS_PER_DAY);

      const nextByDate = { ...(intradayStore.byDate || {}) };
      nextByDate[todayCst] = {
        updatedAt: checkedAt,
        source,
        latest: latestPayload,
        events: mergedEvents,
        ticks,
      };
      const keepDates = Object.keys(nextByDate).sort().slice(-MAX_SAVED_DAYS);
      const trimmed = {};
      for (const d of keepDates) trimmed[d] = nextByDate[d];
      saveIntradayBuySignalsAtomic({
        version: 1,
        updatedAt: checkedAt,
        byDate: trimmed,
      });

      return {
        ...latestPayload,
        savedSnapshot: true,
        skippedNonTradingDay: false,
        events: mergedEvents,
        ticks,
        newlyTriggered,
        tickCount: ticks.length,
      };
    }

    return {
      ...latestPayload,
      savedSnapshot: false,
      skippedNonTradingDay: save && !isSameTradingDay,
      events: existingEvents,
      ticks: Array.isArray(prevDay.ticks) ? prevDay.ticks : [],
      newlyTriggered,
      tickCount: Array.isArray(prevDay.ticks) ? prevDay.ticks.length : 0,
    };
  });
}

export async function getIntradayMonitorPayload({
  dateParam = "",
  includeAllWatch = false,
  timeParam = "",
  refresh = false,
  save = false,
  forceSave = false,
  source = "manual",
} = {}) {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam || "").trim())
    ? String(dateParam).trim()
    : "";
  const todayCst = getTodayCstDate();

  // 定时任务或未指定日期：保持今日实时/快照流程
  if (save) {
    return runIntradayMonitorTick({ save, forceSave, source, includeAllWatch });
  }

  if (cleanDate && cleanDate !== todayCst) {
    const recent = await listParquetFilesUpTo(cleanDate, 5);
    const resolvedDate = recent.at(-1)?.date || cleanDate;
    if (cleanDate < todayCst || resolvedDate < todayCst) {
      return runHistoricalIntradayReplay({
        requestedDate: cleanDate,
        signalDate: resolvedDate,
        includeAllWatch,
        timeParam,
        refresh,
      });
    }
  }

  if (refresh || includeAllWatch) {
    return runIntradayMonitorTick({ save: false, forceSave, source, includeAllWatch });
  }

  const store = await loadIntradayBuySignals();
  const targetKey = cleanDate || (store.byDate?.[todayCst] ? todayCst : Object.keys(store.byDate || {}).sort().at(-1) || todayCst);
  const entry = store.byDate?.[targetKey];
  if (entry?.latest) {
    return {
      ...entry.latest,
      mode: entry.latest.mode || "live",
      savedSnapshot: true,
      events: Array.isArray(entry.events) ? entry.events : [],
      ticks: Array.isArray(entry.ticks) ? entry.ticks : [],
      newlyTriggered: [],
      tickCount: Array.isArray(entry.ticks) ? entry.ticks.length : 0,
    };
  }
  return runIntradayMonitorTick({ save: false, source: "preview", includeAllWatch });
}
