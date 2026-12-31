import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { isMainBoardCode, normalizeDailyBars, scoreWatchCandidate } from "./first-board-watch-score.js";
import { loadMarketBullBearContext } from "./sector-bull-bear-service.js";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";
import { loadPointInTimeTopics } from "./ai-auto-classify-service.js";
import { TOP_PERCENT_RATIO, selectTopPercent } from "./first-board-buy-score.js";
import {
  buildTopicAndSectorHint,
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

function buildBaselineMap(savedEntry) {
  const map = new Map();
  const p = savedEntry?.payload;
  if (!p) return map;
  for (const list of [p.gradeS, p.gradeA, p.gradeB, p.gradeC, p.filteredHighOpen]) {
    for (const item of list || []) {
      const code = normalizeCode(item?.code);
      if (code) map.set(code, item);
    }
  }
  return map;
}

export async function runIntradayMonitorTick({
  save = false,
  forceSave = false,
  source = "scheduled_5m",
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
      if (!scored.eligible || (scored.grade !== "A" && scored.grade !== "B")) continue;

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

    const baselineMap = buildBaselineMap(dailyBuyStore.byDate?.[todayCst]);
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
      watchDate,
      signalDate: todayCst,
      quoteTime,
      timeLabel,
      checkedAt,
      source,
      hasBaseline0930: baselineMap.size > 0,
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

    if (save && (forceSave || isSameTradingDay)) {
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
  refresh = false,
  save = false,
  forceSave = false,
  source = "manual",
} = {}) {
  if (refresh || save) {
    return runIntradayMonitorTick({ save, forceSave, source });
  }
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam || "").trim())
    ? String(dateParam).trim()
    : "";
  const store = await loadIntradayBuySignals();
  const todayCst = getTodayCstDate();
  const targetKey = cleanDate || (store.byDate?.[todayCst] ? todayCst : Object.keys(store.byDate || {}).sort().at(-1) || todayCst);
  const entry = store.byDate?.[targetKey];
  if (entry?.latest) {
    return {
      ...entry.latest,
      savedSnapshot: true,
      events: Array.isArray(entry.events) ? entry.events : [],
      ticks: Array.isArray(entry.ticks) ? entry.ticks : [],
      newlyTriggered: [],
      tickCount: Array.isArray(entry.ticks) ? entry.ticks.length : 0,
    };
  }
  return runIntradayMonitorTick({ save: false, source: "preview" });
}
