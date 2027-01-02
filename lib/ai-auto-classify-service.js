import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo, statSignature } from "./json-store.js";
import { topicCalendar } from "./topic-calendar.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { topicId } from "../app/lib/topicTree.js";
import { getLimitRatioPct, isPriceLimitUp } from "./sector-bull-bear.js";
import {
  AI_DECISIONS_PATH,
  TOPIC_LIFECYCLE_PATH,
  applyClassificationToTopics,
  buildCleanPermanentBacktestBaseline,
  buildHighRelPermanentBacktestBaseline,
  buildEphemeralConceptRegistry,
  buildPointInTimeConceptRegistry,
  buildPointInTimeTopics,
  stripLifecycleMembersFromTopics,
  checkDeepSeekBalance,
  classifyStockWithAI,
  determineMembershipKind,
  extractStockTopicsFromTree,
  loadAiDecisions,
  loadTopicLifecycle,
  pruneExpiredTransientMembers,
  reconcileTransientOnNewSignal,
  saveAiDecisionsAtomic,
  saveCustomTopicsAtomic,
  saveTopicLifecycleAtomic,
} from "./ai-topic-classifier.js";
import {
  BACKTEST_CONCEPT_POOL_PATH,
  CONCEPT_REGISTRY_PATH,
  ensureConceptConstituents,
  fetchStockQqConcepts,
  isConceptLinkAllowed,
  loadConceptRegistry,
  persistConceptRegistry,
  sanitizeTopicConceptLinks,
} from "./concept-registry.js";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";

const require = createRequire(path.join(process.cwd(), "package.json"));
const duckdb = require("duckdb");

const ROOT = process.cwd();
const FIVE_MIN_DIR = path.join(ROOT, "5分钟数据");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
export const THS_REASON_HISTORY_PATH = path.join(ROOT, "data", "ths_reason_history.json");
export const BACKTEST_BASE_TOPICS_PATH = path.join(ROOT, "data", "backtest_base_topics.json");
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);
const MAX_IDLE_TRADING_DAYS = 30;

// 进程内串行互斥锁，防止收盘任务/回测/手动点击并发覆写题材树
let autoClassifyChain = Promise.resolve();
function runSerialized(fn) {
  const next = autoClassifyChain.then(fn, fn);
  autoClassifyChain = next.catch(() => {});
  return next;
}

function getTodayCstDate() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function saveThsReasonHistoryAtomic(store) {
  mkdirSync(path.dirname(THS_REASON_HISTORY_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(THS_REASON_HISTORY_PATH), ".ths_reason_history.writing.json");
  writeFileSync(
    stagePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), byDate: store.byDate || {} }),
    "utf8",
  );
  renameSync(stagePath, THS_REASON_HISTORY_PATH);
  invalidateJsonMemo(THS_REASON_HISTORY_PATH);
}

/**
 * 获取某日同花顺涨停池异动解读（历史日期持久化到 data/ths_reason_history.json，永久留存）。
 */
async function getThsReasonMapForDate(dateStr, historyStore) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ""))) return { map: new Map(), dirty: false };
  const isHistorical = dateStr < getTodayCstDate();
  const cachedDay = historyStore.byDate?.[dateStr];
  if (isHistorical && cachedDay && typeof cachedDay === "object" && Object.keys(cachedDay).length > 0) {
    const map = new Map();
    for (const [code, entry] of Object.entries(cachedDay)) {
      map.set(normalizeCode(code), entry);
    }
    return { map, dirty: false };
  }

  const compact = dateStr.replace(/-/g, "");
  const map = new Map();
  const dayObj = {};
  try {
    const fields = "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004";
    for (let page = 1; page <= 5; page += 1) {
      const url = `https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=${page}&limit=200&field=${fields}&filter=HS,GEM2STAR&date=${compact}&order_field=330324&order_type=0`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0",
          Referer: "https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) break;
      const payload = await res.json();
      const list = Array.isArray(payload?.data?.info) ? payload.data.info : [];
      for (const item of list) {
        const code = normalizeCode(item?.code);
        const reason = String(item?.reason_type || "").trim();
        const name = String(item?.name || "").trim();
        if (/^\d{6}$/.test(code) && reason) {
          const entry = { name, reason };
          map.set(code, entry);
          dayObj[code] = entry;
        }
      }
      const totalPages = Number(payload?.data?.page?.count || 1);
      if (page >= totalPages || list.length === 0) break;
    }
  } catch {
    // 网络失败时若存在旧缓存则回退
    if (cachedDay && typeof cachedDay === "object") {
      for (const [code, entry] of Object.entries(cachedDay)) {
        map.set(normalizeCode(code), entry);
      }
      return { map, dirty: false };
    }
  }

  let dirty = false;
  if (Object.keys(dayObj).length > 0) {
    historyStore.byDate = historyStore.byDate || {};
    historyStore.byDate[dateStr] = dayObj;
    dirty = true;
  }
  return { map, dirty };
}

function collectClassifiedCodes(topicsData) {
  const set = new Set();
  for (const root of topicsData?.topics || []) {
    if (!root || root.dynamic || EXCLUDED_ROOT_TITLES.has(String(root.title || "").trim())) continue;
    const walk = (n) => {
      if (!n) return;
      if (n.node_type === "stock" && n.stock_code) set.add(normalizeCode(n.stock_code));
      for (const ch of n.children || []) walk(ch);
    };
    walk(root);
  }
  return set;
}

function listExistingRootTopics(topicsData) {
  return (topicsData?.topics || [])
    .filter((t) => t && !t.dynamic && !EXCLUDED_ROOT_TITLES.has(String(t.title || "").trim()))
    .map((t) => String(t.title || "").trim())
    .filter(Boolean);
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 并发安全的自动 AI 智能题材归类 + 概念全量成分同步服务。
 * - 若所有目标股已归入有效自定义题材（且 onlyUnclassified=true），直接零耗时跳过；
 * - 同一股同一异动解读命中 ai_topic_decisions.json 永久缓存，不重复扣费；
 * - 遇到 DeepSeek 402/429 余额不足或频率受限时返回 quotaWarning 并回退本地规则归类。
 */
function saveBacktestBaseTopicsAtomic(topicsData) {
  mkdirSync(path.dirname(BACKTEST_BASE_TOPICS_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(BACKTEST_BASE_TOPICS_PATH), ".backtest_base_topics.writing.json");
  writeFileSync(stagePath, JSON.stringify(topicsData), "utf8");
  renameSync(stagePath, BACKTEST_BASE_TOPICS_PATH);
  invalidateJsonMemo(BACKTEST_BASE_TOPICS_PATH);
}

/**
 * 幂等初始化「历史回测专用隔离池」：
 * - data/backtest_base_topics.json：仅包含手工静态基准题材（剥离所有 AI 动态生命周期成员）
 * - data/backtest_concept_pool.json：独立概念成分池，按手工基准/最早异动日标注 linkFirstSeen 与 firstSeenDate
 */
export const BACKTEST_BASELINE_VERSION = 4;

const MANUAL_CORE_CONCEPT_MAP = {
  光纤: ["光纤概念", "光通信"],
  可控核聚变: ["可控核聚变"],
  网络安全: ["网络安全", "数据安全"],
  人形机器人: ["人形机器人", "机器人概念"],
  电池: ["锂电池概念", "固态电池"],
  pcb: ["PCB概念", "覆铜板"],
  稀土永磁: ["稀土永磁"],
  创新药: ["创新药"],
  算力: ["东数西算/算力", "算力租赁"],
  国产替代光刻机: ["光刻机", "光刻胶"],
  消费旅游: ["旅游概念"],
  汽车: ["汽车整车概念", "新能源车"],
  商业航天: ["商业航天"],
  房地产: ["房地产开发概念"],
  化工: ["化学原料概念"],
};

function pickCleanManualConceptLinks(manualRootTitles, liveConcepts) {
  const concepts = liveConcepts?.concepts || {};
  const conceptNames = Object.keys(concepts);
  const norm = (s) => String(s || "").trim().replace(/概念$/g, "").replace(/[\s/()（）·-]/g, "").toLowerCase();
  const topicConceptLinks = {};
  const linkFirstSeen = {};
  const coreConceptNames = new Set();

  for (const rootTitle of manualRootTitles) {
    const preferred = MANUAL_CORE_CONCEPT_MAP[rootTitle] || [];
    const matched = [];
    for (const cname of preferred) {
      if (concepts[cname] && !matched.includes(cname)) matched.push(cname);
    }
    if (!matched.length) {
      const targetNorm = norm(rootTitle);
      for (const cname of conceptNames) {
        if (norm(cname) === targetNorm && !matched.includes(cname)) {
          matched.push(cname);
          break;
        }
      }
    }
    if (matched.length > 0) {
      topicConceptLinks[rootTitle] = matched;
      linkFirstSeen[rootTitle] = {};
      for (const cname of matched) {
        linkFirstSeen[rootTitle][cname] = "2024-01-01";
        coreConceptNames.add(cname);
      }
    }
  }
  return { topicConceptLinks, linkFirstSeen, coreConceptNames };
}

/**
 * 强制或按版本重建绝对纯净的「回测专用基准池」：
 * - data/backtest_base_topics.json：仅保留手工永久核心题材与股票，剔除全部 AI 入库成员；
 * - data/backtest_concept_pool.json：保留概念静态成分缓存，但 topicConceptLinks 仅保留手工核心题材的纯净 1 对 1/2 核心概念链接，绝不含 AI 污染链接。
 */
export async function resetBacktestPoolsToCleanBaseline({ force = false } = {}) {
  const hasBase = existsSync(BACKTEST_BASE_TOPICS_PATH);
  const hasConcept = existsSync(BACKTEST_CONCEPT_POOL_PATH);
  if (!force && hasBase && hasConcept) {
    const [curBase, curConcept] = await Promise.all([
      readJsonMemo(BACKTEST_BASE_TOPICS_PATH, {}),
      readJsonMemo(BACKTEST_CONCEPT_POOL_PATH, {}),
    ]);
    if (
      curBase?.baselineVersion === BACKTEST_BASELINE_VERSION &&
      curConcept?.baselineVersion === BACKTEST_BASELINE_VERSION
    ) {
      return { rebuilt: false, baselineVersion: BACKTEST_BASELINE_VERSION };
    }
  }

  const isValidConceptEntry = (entry) => Boolean(
    entry && (
      (Array.isArray(entry.highRelCodes) && entry.highRelCodes.length > 0) ||
      (Array.isArray(entry.codes) && entry.codes.length > 0) ||
      (Array.isArray(entry.members) && entry.members.length > 0)
    ),
  );

  const [liveTopics, liveLifecycle, decisionsStore, liveConcepts, existingBtConcepts, sectorMapData] = await Promise.all([
    readJsonMemo(CUSTOM_TOPICS_PATH, { version: 1, revision: "initial", topics: [] }),
    loadTopicLifecycle(),
    loadAiDecisions(),
    loadConceptRegistry(CONCEPT_REGISTRY_PATH),
    hasConcept ? loadConceptRegistry(BACKTEST_CONCEPT_POOL_PATH) : Promise.resolve({ concepts: {}, topicConceptLinks: {} }),
    readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
  ]);

  const nextConcepts = {};
  const mergedRawConcepts = { ...(existingBtConcepts?.concepts || {}), ...(liveConcepts.concepts || {}) };
  for (const [cName, entry] of Object.entries(mergedRawConcepts)) {
    if (!isValidConceptEntry(entry)) continue;
    nextConcepts[cName] = {
      ...entry,
      firstSeenDate: "2024-01-01",
    };
  }

  const manualRoots = (liveTopics.topics || [])
    .filter((t) => t && !t.dynamic && t.title && !EXCLUDED_ROOT_TITLES.has(String(t.title).trim()))
    .map((t) => String(t.title).trim());
  const manualCore = pickCleanManualConceptLinks(manualRoots, { concepts: nextConcepts });
  const topicConceptLinks = {};
  const linkFirstSeen = {};
  const mergeLinkMap = (sourceLinks) => {
    for (const [rootTitle, cList] of Object.entries(sourceLinks || {})) {
      if (!rootTitle || EXCLUDED_ROOT_TITLES.has(String(rootTitle).trim()) || !Array.isArray(cList)) continue;
      for (const cName of cList) {
        if (!cName || !nextConcepts[cName] || !isConceptLinkAllowed(rootTitle, cName)) continue;
        if (!topicConceptLinks[rootTitle]) topicConceptLinks[rootTitle] = [];
        if (!topicConceptLinks[rootTitle].includes(cName)) {
          topicConceptLinks[rootTitle].push(cName);
        }
        if (!linkFirstSeen[rootTitle]) linkFirstSeen[rootTitle] = {};
        linkFirstSeen[rootTitle][cName] = "2024-01-01";
      }
    }
  };
  mergeLinkMap(manualCore.topicConceptLinks);
  mergeLinkMap(existingBtConcepts?.topicConceptLinks);
  mergeLinkMap(liveConcepts?.topicConceptLinks);

  const conceptPayload = {
    version: 1,
    baselineVersion: BACKTEST_BASELINE_VERSION,
    updatedAt: new Date().toISOString(),
    concepts: nextConcepts,
    topicConceptLinks,
    linkFirstSeen,
  };
  mkdirSync(path.dirname(BACKTEST_CONCEPT_POOL_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(BACKTEST_CONCEPT_POOL_PATH), ".backtest_concept_pool.writing.json");
  writeFileSync(stagePath, JSON.stringify(conceptPayload), "utf8");
  renameSync(stagePath, BACKTEST_CONCEPT_POOL_PATH);
  invalidateJsonMemo(BACKTEST_CONCEPT_POOL_PATH);

  const cleaned = buildHighRelPermanentBacktestBaseline(liveTopics, conceptPayload, sectorMapData, {
    lifecycleStore: liveLifecycle,
    decisionsStore,
  });
  const baseTopics = {
    ...cleaned.topicsData,
    baselineVersion: BACKTEST_BASELINE_VERSION,
    rebuiltAt: new Date().toISOString(),
  };
  saveBacktestBaseTopicsAtomic(baseTopics);

  return {
    rebuilt: true,
    baselineVersion: BACKTEST_BASELINE_VERSION,
    removedTransientCount: cleaned.removedTransientCount,
    removedCount: cleaned.removedTransientCount,
    keptRootCount: cleaned.keptRootCount,
    keptStockCount: cleaned.keptStockCount,
    conceptCount: Object.keys(nextConcepts).length,
    topicLinkCount: Object.values(topicConceptLinks).reduce((s, l) => s + l.length, 0),
  };
}

export async function ensureBacktestPoolsInitialized() {
  return resetBacktestPoolsToCleanBaseline({ force: false });
}

/**
 * 将历史交易日的同花顺客观涨停原因一次性抓取并永久持久化到 data/ths_reason_history.json。
 * 已缓存的历史日期直接跳过，零重复请求。
 */
export async function ensureThsReasonsPersistedForDates(dates = [], { maxFetch = 40 } = {}) {
  const todayCst = getTodayCstDate();
  const historyRaw = await readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} });
  const historyStore = { version: 1, byDate: structuredClone(historyRaw?.byDate || {}) };

  const missingDates = [...new Set(
    (dates || [])
      .map((d) => String(d || "").trim())
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < todayCst),
  )]
    .filter((d) => {
      const existing = historyStore.byDate?.[d];
      return !existing || typeof existing !== "object" || Object.keys(existing).length === 0;
    })
    .sort((a, b) => b.localeCompare(a))
    .slice(0, maxFetch);

  if (!missingDates.length) {
    return { historyStore, fetchedDates: [] };
  }

  const fetchedDates = [];
  let dirty = false;
  await runWithConcurrency(missingDates, 4, async (d) => {
    const res = await getThsReasonMapForDate(d, historyStore);
    if (res.dirty) {
      dirty = true;
      fetchedDates.push(d);
    }
  });

  if (dirty) {
    saveThsReasonHistoryAtomic(historyStore);
  }
  return { historyStore, fetchedDates };
}

export async function runAutoAiClassify({
  dates = [],
  codesByDate = null,
  onlyUnclassified = true,
  maxTotalStocks = 60,
  reasonOverrides = null,
  targetPool = "auto",
} = {}) {
  return runSerialized(async () => {
    return runDailyMarketTask(async () => {
      const cal = await topicCalendar().catch(() => ({ days: [] }));
      const sortedCal = [...(cal.days || [])].sort();
      const latestDay = sortedCal.at(-1) || "";
      const todayCst = getTodayCstDate();
      const targetDates = [...new Set(
        (Array.isArray(dates) && dates.length ? dates : [latestDay])
          .map((d) => String(d || "").trim())
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
      )];

      const isBacktestPool =
        targetPool === "backtest" ||
        (targetPool === "auto" && targetDates.length > 0 && targetDates.every((d) => d < todayCst));

      if (isBacktestPool) {
        await ensureBacktestPoolsInitialized();
      }
      const activeConceptPath = isBacktestPool ? BACKTEST_CONCEPT_POOL_PATH : CONCEPT_REGISTRY_PATH;
      const activeTopicsPath = isBacktestPool ? BACKTEST_BASE_TOPICS_PATH : CUSTOM_TOPICS_PATH;

      const [topicsRaw, sectorMapData, decisionsStore, conceptRegistry, historyRaw, lifecycleRaw] = await Promise.all([
        readJsonMemo(activeTopicsPath, { version: 1, revision: "initial", topics: [] }),
        readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
        loadAiDecisions(),
        loadConceptRegistry(activeConceptPath).then((r) => (isBacktestPool ? structuredClone(r) : r)),
        readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
        isBacktestPool ? Promise.resolve({ version: 1, members: {} }) : loadTopicLifecycle(),
      ]);

      const topicsData = structuredClone(topicsRaw);
      const historyStore = { version: 1, byDate: structuredClone(historyRaw?.byDate || {}) };
      const lifecycleStore = { version: 1, members: structuredClone(lifecycleRaw?.members || {}) };
      const isExpiredHistoricalDate = (dateStr) => {
        if (!latestDay || !dateStr || dateStr >= latestDay) return false;
        let curIdx = sortedCal.indexOf(latestDay);
        if (curIdx < 0) curIdx = sortedCal.length - 1;
        let dIdx = sortedCal.indexOf(dateStr);
        if (dIdx < 0) dIdx = sortedCal.filter((d) => d <= dateStr).length - 1;
        if (curIdx < 0 || dIdx < 0) return false;
        return curIdx - dIdx > MAX_IDLE_TRADING_DAYS;
      };
      const pitClassifiedCache = new Map();
      const getClassifiedSetAsOf = (dateStr) => {
        if (!dateStr) return collectClassifiedCodes(topicsData);
        if (!pitClassifiedCache.has(dateStr)) {
          const { topicsData: pitTree } = buildPointInTimeTopics({
            topicsData,
            lifecycleStore,
            historyStore,
            decisionsStore,
            tradingDays: sortedCal,
            asOfDate: dateStr,
            maxIdleTradingDays: MAX_IDLE_TRADING_DAYS,
          });
          pitClassifiedCache.set(dateStr, collectClassifiedCodes(pitTree));
        }
        return pitClassifiedCache.get(dateStr);
      };
      let topicsChanged = false;
      let lifecycleChanged = false;
      const prunedItems = [];

      const sectorHintMap = new Map();
      const stockNameMap = new Map();
      for (const s of sectorMapData?.stocks || []) {
        const code = normalizeCode(s?.code);
        if (!code) continue;
        if (s?.name) stockNameMap.set(code, String(s.name).trim());
        const c0 = (s?.classifications || [])[0] || {};
        const hint = [s?.primary_sector || c0.primary_sector, c0.secondary_sector].filter(Boolean).join("/");
        if (hint) sectorHintMap.set(code, hint);
      }

      // 收集需要归类的目标股票（按股票去重，优先最新日期解读）
      const targetMap = new Map();
      let historyDirty = false;
      const orderedDates = [...targetDates].sort((a, b) => b.localeCompare(a));

      for (const targetDate of orderedDates) {
        if (targetMap.size >= maxTotalStocks) break;
        const explicitCodes = codesByDate instanceof Map
          ? codesByDate.get(targetDate)
          : codesByDate?.[targetDate];

        let candidateCodes = [];
        let dailyNameMap = new Map();

        if (Array.isArray(explicitCodes) && explicitCodes.length > 0) {
          candidateCodes = explicitCodes.map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c));
        } else {
          const todayData = await loadDailyMarket(targetDate, { localOnly: true }).catch(() => null);
          if (!todayData || todayData.error) continue;
          const dayIdx = sortedCal.indexOf(todayData.date);
          const prevDate = dayIdx > 0 ? sortedCal[dayIdx - 1] : null;
          const prevData = prevDate ? await loadDailyMarket(prevDate, { localOnly: true }).catch(() => null) : null;
          const prevLimitSet = new Set(
            (!prevData?.error && Array.isArray(prevData?.limitUpStocks))
              ? prevData.limitUpStocks.map((s) => normalizeCode(s.code))
              : [],
          );
          for (const s of todayData.limitUpStocks || []) {
            const code = normalizeCode(s.code);
            if (!code || prevLimitSet.has(code)) continue;
            candidateCodes.push(code);
            if (s.name) dailyNameMap.set(code, String(s.name).trim());
          }
        }

        const dateClassifiedSet = onlyUnclassified ? getClassifiedSetAsOf(targetDate) : null;
        const needCodes = candidateCodes.filter((code) => {
          if (targetMap.has(code)) return false;
          if (onlyUnclassified && dateClassifiedSet?.has(code)) return false;
          return true;
        });
        if (!needCodes.length) continue;

        const { map: reasonMap, dirty } = await getThsReasonMapForDate(targetDate, historyStore);
        if (dirty) historyDirty = true;

        // 规则 A：仅对近期有效窗口内（<= 30 交易日）的异动更新实时题材树，避免历史回测用旧异动误删新题材
        if (!isExpiredHistoricalDate(targetDate)) {
          for (const [rCode, rInfo] of reasonMap.entries()) {
            if (!rInfo?.reason) continue;
            const rec = reconcileTransientOnNewSignal({
              topicsData,
              lifecycleStore,
              code: rCode,
              newRootTopic: null,
              rawReason: rInfo.reason,
              signalDate: targetDate,
            });
            if (rec.changed) {
              topicsChanged = true;
              lifecycleChanged = true;
            }
            if (rec.removedTopics.length) prunedItems.push(...rec.removedTopics);
          }
        }

        for (const code of needCodes) {
          if (targetMap.size >= maxTotalStocks) break;
          const ths = reasonMap.get(code);
          const overrideReason = reasonOverrides?.[code] || "";
          const name = dailyNameMap.get(code) || ths?.name || stockNameMap.get(code) || code;
          targetMap.set(code, {
            date: targetDate,
            code,
            name,
            reasonType: overrideReason || ths?.reason || "",
          });
        }
      }

      if (historyDirty) {
        saveThsReasonHistoryAtomic(historyStore);
      }

      const targets = [...targetMap.values()];
      const currentDateForPrune = latestDay || orderedDates[0];
      if (!targets.length) {
        if (!isBacktestPool) {
          const exp = pruneExpiredTransientMembers({
            topicsData,
            lifecycleStore,
            tradingDays: sortedCal,
            currentDate: currentDateForPrune,
            maxIdleTradingDays: MAX_IDLE_TRADING_DAYS,
          });
          if (exp.changed) {
            topicsChanged = true;
            lifecycleChanged = true;
          }
          if (exp.prunedItems.length) prunedItems.push(...exp.prunedItems);
          if (topicsChanged) {
            topicsData.revision = topicId();
            saveCustomTopicsAtomic(topicsData);
          }
          if (lifecycleChanged) saveTopicLifecycleAtomic(lifecycleStore);
        }
        const balance = await checkDeepSeekBalance();
        return {
          ok: true,
          dates: targetDates,
          processedCount: 0,
          newlyClassifiedCount: 0,
          prunedCount: prunedItems.length,
          prunedItems,
          createdRoots: [],
          createdSubGroups: [],
          syncedConcepts: [],
          items: [],
          balanceInfo: balance,
          quotaWarning: balance.quotaWarning || null,
        };
      }

      const existingRoots = listExistingRootTopics(topicsData);
      let quotaWarning = null;

      // 受控 4 并发拉取腾讯概念 + 执行 DeepSeek 归类
      const classifiedResults = await runWithConcurrency(targets, 4, async (item) => {
        const qqConceptsRaw = await fetchStockQqConcepts(item.code);
        const qqConceptNames = qqConceptsRaw.map((c) => c.name);
        const decision = await classifyStockWithAI({
          code: item.code,
          name: item.name,
          reasonType: item.reasonType,
          existingRootTopics: existingRoots,
          qqConcepts: qqConceptNames,
          primarySectorHint: sectorHintMap.get(item.code) || "",
          decisionsStore,
        });
        if (decision?.quotaWarning && !quotaWarning) quotaWarning = decision.quotaWarning;
        return { item, qqConceptsRaw, decision };
      });

      let decisionsChanged = false;
      const createdRoots = [];
      const createdSubGroups = [];
      const itemsOut = [];
      const conceptsToSync = new Map();

      for (const { item, qqConceptsRaw, decision } of classifiedResults) {
        if (!decision?.rootTopic) {
          itemsOut.push({
            date: item.date,
            code: item.code,
            name: item.name,
            rawReason: item.reasonType,
            status: "skipped",
            reason: "无有效题材标签",
          });
          continue;
        }
        if (decision.source === "deepseek" && !decision.cached) {
          decisionsChanged = true;
        }

        const itemExpiredForLive = isBacktestPool || isExpiredHistoricalDate(item.date);
        let applyRes = { changed: false, createdRoot: false, createdSubGroup: false };
        if (!itemExpiredForLive) {
          // 近期有效窗口内才写入实时 custom_topics.json 并执行规则 A 换线
          const rec = reconcileTransientOnNewSignal({
            topicsData,
            lifecycleStore,
            code: item.code,
            newRootTopic: decision.rootTopic,
            rawReason: item.reasonType,
            signalDate: item.date,
          });
          if (rec.changed) {
            topicsChanged = true;
            lifecycleChanged = true;
          }
          if (rec.removedTopics.length) prunedItems.push(...rec.removedTopics);

          applyRes = applyClassificationToTopics(topicsData, decision, item);
          if (applyRes.changed) topicsChanged = true;
          if (applyRes.createdRoot && !createdRoots.includes(decision.rootTopic)) {
            createdRoots.push(decision.rootTopic);
            if (!existingRoots.includes(decision.rootTopic)) existingRoots.push(decision.rootTopic);
          }
          if (applyRes.createdSubGroup && decision.subGroup) {
            createdSubGroups.push(`${decision.rootTopic} / ${decision.subGroup}`);
          }
        }
        const cKey = `${decision.rootTopic}|${decision.conceptName || decision.rootTopic}`;
        const prevSync = conceptsToSync.get(cKey);
        if (!prevSync) {
          conceptsToSync.set(cKey, {
            conceptName: decision.conceptName || decision.rootTopic,
            sampleCode: item.code,
            rootTopicTitle: decision.rootTopic,
            stockConcepts: qqConceptsRaw,
            signalDate: item.date,
          });
        } else if (item.date && (!prevSync.signalDate || item.date < prevSync.signalDate)) {
          prevSync.signalDate = item.date;
        }
        itemsOut.push({
          date: item.date,
          code: item.code,
          name: item.name,
          rawReason: item.reasonType,
          rootTopic: decision.rootTopic,
          subGroup: decision.subGroup || null,
          conceptName: decision.conceptName || null,
          source: decision.source,
          cached: Boolean(decision.cached),
          reason: decision.reason || "",
          createdRoot: applyRes.createdRoot,
          createdSubGroup: applyRes.createdSubGroup,
          status: "classified",
        });
      }

      // 先同步并核验概念高相关池，再写入每个成员的 permanent / transient 生命周期类型
      const syncedConcepts = [];
      let registryDirty = false;
      for (const req of conceptsToSync.values()) {
        const syncRes = await ensureConceptConstituents({
          ...req,
          registryState: conceptRegistry,
          sectorMapData,
          registryPath: activeConceptPath,
          signalDate: req.signalDate || "",
        });
        if (syncRes.updated) registryDirty = true;
        if (syncRes.quotaWarning && !quotaWarning) quotaWarning = syncRes.quotaWarning;
        if (syncRes.ok) {
          syncedConcepts.push({
            rootTopic: req.rootTopicTitle,
            conceptName: syncRes.conceptName,
            membersCount: syncRes.membersCount,
          });
          // 回写 resolvedConceptName 到 AI 决策字典缓存，确保下次内存重放精准命中概念成分池
          if (syncRes.conceptName) {
            for (const out of itemsOut) {
              if (out.status !== "classified" || out.rootTopic !== req.rootTopicTitle) continue;
              const targetConcept = out.conceptName || out.rootTopic;
              if (targetConcept === req.conceptName) {
                const dKey = `${out.code}|${String(out.rawReason || "").trim()}`;
                const dEntry = decisionsStore.decisions?.[dKey];
                if (dEntry && dEntry.resolvedConceptName !== syncRes.conceptName) {
                  dEntry.resolvedConceptName = syncRes.conceptName;
                  decisionsChanged = true;
                }
              }
            }
          }
        }
      }
      if (registryDirty) {
        if (isBacktestPool) {
          // v3 跨月复用：回测模式持久化已核验的高相关 concepts 与对应 topicConceptLinks（绝不触碰实盘 concept_constituents.json）
          const hasValidMembers = (entry) => Boolean(
            entry && (
              (Array.isArray(entry.highRelCodes) && entry.highRelCodes.length > 0) ||
              (Array.isArray(entry.codes) && entry.codes.length > 0) ||
              (Array.isArray(entry.members) && entry.members.length > 0)
            ),
          );
          const diskBtPool = existsSync(BACKTEST_CONCEPT_POOL_PATH)
            ? JSON.parse(readFileSync(BACKTEST_CONCEPT_POOL_PATH, "utf8"))
            : { version: 1, baselineVersion: BACKTEST_BASELINE_VERSION, concepts: {}, topicConceptLinks: {}, linkFirstSeen: {} };
          const nextStaticConcepts = { ...(diskBtPool?.concepts || {}) };
          for (const [cName, entry] of Object.entries(conceptRegistry.concepts || {})) {
            if (!hasValidMembers(entry)) continue;
            nextStaticConcepts[cName] = {
              ...entry,
              firstSeenDate: "2024-01-01",
            };
          }
          const nextLinks = structuredClone(diskBtPool?.topicConceptLinks || {});
          const nextLinkFirstSeen = structuredClone(diskBtPool?.linkFirstSeen || {});
          for (const [rootTitle, cList] of Object.entries(conceptRegistry.topicConceptLinks || {})) {
            if (!rootTitle || EXCLUDED_ROOT_TITLES.has(String(rootTitle).trim()) || !Array.isArray(cList)) continue;
            for (const cName of cList) {
              if (!cName || !nextStaticConcepts[cName] || !isConceptLinkAllowed(rootTitle, cName)) continue;
              if (!nextLinks[rootTitle]) nextLinks[rootTitle] = [];
              if (!nextLinks[rootTitle].includes(cName)) nextLinks[rootTitle].push(cName);
              if (!nextLinkFirstSeen[rootTitle]) nextLinkFirstSeen[rootTitle] = {};
              nextLinkFirstSeen[rootTitle][cName] = "2024-01-01";
            }
          }
          const safePayload = {
            version: 1,
            baselineVersion: BACKTEST_BASELINE_VERSION,
            updatedAt: new Date().toISOString(),
            concepts: nextStaticConcepts,
            topicConceptLinks: nextLinks,
            linkFirstSeen: nextLinkFirstSeen,
          };
          mkdirSync(path.dirname(BACKTEST_CONCEPT_POOL_PATH), { recursive: true });
          const stageBt = path.join(path.dirname(BACKTEST_CONCEPT_POOL_PATH), ".backtest_concept_pool.writing.json");
          writeFileSync(stageBt, JSON.stringify(safePayload), "utf8");
          renameSync(stageBt, BACKTEST_CONCEPT_POOL_PATH);
          invalidateJsonMemo(BACKTEST_CONCEPT_POOL_PATH);
        } else {
          persistConceptRegistry(conceptRegistry, activeConceptPath);
        }
      }

      const btPermanentItems = [];
      for (const out of itemsOut) {
        if (out.status !== "classified") continue;
        const kind = determineMembershipKind({
          code: out.code,
          rootTopic: out.rootTopic,
          conceptRegistry,
          sectorMapData,
        });
        out.membershipKind = kind;
        if (isBacktestPool) {
          // v3：仅 permanent（高相关主业股）写入 backtest_base_topics.json 供跨月复用；transient 纯炒作股绝不持久化
          if (kind === "permanent") {
            btPermanentItems.push(out);
          }
          continue;
        }
        const outExpiredForLive = isExpiredHistoricalDate(out.date);
        // 历史超 30 日的永久高相关股仍可补入实时题材库，但短期炒作股只保留在 ths_reason_history + ai_topic_decisions，不污染今日实时库
        if (outExpiredForLive && kind !== "permanent") {
          continue;
        }
        if (outExpiredForLive && kind === "permanent") {
          const permRes = applyClassificationToTopics(
            topicsData,
            { rootTopic: out.rootTopic, subGroup: out.subGroup || null },
            { code: out.code, name: out.name },
          );
          if (permRes.changed) topicsChanged = true;
        }
        const lcKey = `${out.code}|${out.rootTopic}`;
        const prev = lifecycleStore.members[lcKey];
        lifecycleStore.members[lcKey] = {
          code: out.code,
          name: out.name,
          rootTopic: out.rootTopic,
          subGroup: out.subGroup || null,
          kind,
          firstSeenDate: prev?.firstSeenDate ? (out.date < prev.firstSeenDate ? out.date : prev.firstSeenDate) : out.date,
          lastSignalDate: prev?.lastSignalDate && prev.lastSignalDate > out.date ? prev.lastSignalDate : out.date,
          lastReason: out.rawReason || prev?.lastReason || "",
        };
        lifecycleChanged = true;
      }

      if (isBacktestPool && btPermanentItems.length > 0) {
        const diskBtTopics = existsSync(BACKTEST_BASE_TOPICS_PATH)
          ? JSON.parse(readFileSync(BACKTEST_BASE_TOPICS_PATH, "utf8"))
          : { version: 1, revision: "initial", baselineVersion: BACKTEST_BASELINE_VERSION, topics: [] };
        let btTopicsChanged = false;
        for (const item of btPermanentItems) {
          const permRes = applyClassificationToTopics(
            diskBtTopics,
            { rootTopic: item.rootTopic, subGroup: item.subGroup || null },
            { code: item.code, name: item.name },
          );
          if (permRes.changed) btTopicsChanged = true;
        }
        if (btTopicsChanged) {
          diskBtTopics.revision = topicId();
          diskBtTopics.baselineVersion = BACKTEST_BASELINE_VERSION;
          saveBacktestBaseTopicsAtomic(diskBtTopics);
        }
      }
      if (!isBacktestPool) {
        // 规则 B：始终以最新交易日 latestDay 为基准清理超过 30 个交易日未再异动的短期炒作股
        const exp = pruneExpiredTransientMembers({
          topicsData,
          lifecycleStore,
          tradingDays: sortedCal,
          currentDate: currentDateForPrune,
          maxIdleTradingDays: MAX_IDLE_TRADING_DAYS,
        });
        if (exp.changed) {
          topicsChanged = true;
          lifecycleChanged = true;
        }
        if (exp.prunedItems.length) prunedItems.push(...exp.prunedItems);

        if (topicsChanged) {
          topicsData.revision = topicId();
          saveCustomTopicsAtomic(topicsData);
        }
        if (lifecycleChanged) {
          saveTopicLifecycleAtomic(lifecycleStore);
        }
      }
      if (decisionsChanged) {
        saveAiDecisionsAtomic(decisionsStore);
      }

      const balanceInfo = await checkDeepSeekBalance({ force: decisionsChanged || registryDirty });
      return {
        ok: true,
        dates: targetDates,
        processedCount: targets.length,
        newlyClassifiedCount: itemsOut.filter((x) => x.status === "classified").length,
        updatedTopicsCount: itemsOut.filter((x) => x.status === "classified").length,
        prunedCount: prunedItems.length,
        prunedItems,
        createdRoots,
        createdSubGroups,
        syncedConcepts,
        items: itemsOut,
        balanceInfo,
        quotaWarning: quotaWarning || balanceInfo.quotaWarning || null,
      };
    });
  });
}

/**
 * 汇总点时题材树与对应概念池依赖的文件签名，用于服务端 LRU 缓存失效。
 */
export async function getPointInTimeTopicsSignature(asOfDate = "") {
  const cleanAsOf = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || "").trim())
    ? String(asOfDate).trim()
    : "";
  const isHistorical = Boolean(cleanAsOf && cleanAsOf < getTodayCstDate());
  if (isHistorical) {
    const [btSig, bcSig, hSig, dSig] = await Promise.all([
      statSignature(BACKTEST_BASE_TOPICS_PATH),
      statSignature(BACKTEST_CONCEPT_POOL_PATH),
      statSignature(THS_REASON_HISTORY_PATH),
      statSignature(AI_DECISIONS_PATH),
    ]);
    return `bt:${btSig}|${bcSig}|${hSig}|${dSig}`;
  }
  const [tSig, lSig, cSig, hSig, dSig] = await Promise.all([
    statSignature(CUSTOM_TOPICS_PATH),
    statSignature(TOPIC_LIFECYCLE_PATH),
    statSignature(CONCEPT_REGISTRY_PATH),
    statSignature(THS_REASON_HISTORY_PATH),
    statSignature(AI_DECISIONS_PATH),
  ]);
  return `live:${tSig}|${lSig}|${cSig}|${hSig}|${dSig}`;
}

/**
 * 加载截至指定日期 asOfDate 的点时题材树与点时概念池（双池物理隔离，严格零未来函数）。
 * - 历史日期（< 今日）：强制读取 backtest_base_topics.json + backtest_concept_pool.json，重放 <= asOfDate 异动并过滤 linkFirstSeen > asOfDate 的概念。
 * - 今日实时：读取最新 custom_topics.json + concept_constituents.json，保持最新功能零变化。
 */
export async function loadPointInTimeTopics(asOfDate = "", { mode = "auto" } = {}) {
  const cal = await topicCalendar().catch(() => ({ days: [] }));
  const sortedCal = [...(cal.days || [])].sort();
  const todayCst = getTodayCstDate();
  const cleanAsOf = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || "").trim())
    ? String(asOfDate).trim()
    : (sortedCal.at(-1) || todayCst);
  const isHistorical = mode === "backtest" || (mode !== "live" && cleanAsOf < todayCst);

  if (isHistorical) {
    await ensureBacktestPoolsInitialized();
    const [baseTopics, btConceptPool, historyStore, decisionsStore] = await Promise.all([
      readJsonMemo(BACKTEST_BASE_TOPICS_PATH, { version: 1, revision: "initial", topics: [] }),
      loadConceptRegistry(BACKTEST_CONCEPT_POOL_PATH),
      readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
      loadAiDecisions(),
    ]);
    const { topicsData: pitTopics, signalMetaByCode, activatedConcepts } = buildPointInTimeTopics({
      topicsData: baseTopics,
      lifecycleStore: { version: 1, members: {} },
      historyStore,
      decisionsStore,
      tradingDays: sortedCal,
      asOfDate: cleanAsOf,
      maxIdleTradingDays: MAX_IDLE_TRADING_DAYS,
      useRuleFallback: false,
    });
    const pitConceptRegistry = buildEphemeralConceptRegistry(btConceptPool, activatedConcepts);
    return {
      asOfDate: cleanAsOf,
      topicsData: pitTopics,
      conceptRegistry: pitConceptRegistry,
      signalMetaByCode,
      poolMode: "backtest",
    };
  }

  const [topicsData, lifecycleStore, conceptRegistry, historyStore, decisionsStore] = await Promise.all([
    readJsonMemo(CUSTOM_TOPICS_PATH, { version: 1, revision: "initial", topics: [] }),
    loadTopicLifecycle(),
    loadConceptRegistry(CONCEPT_REGISTRY_PATH),
    readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
    loadAiDecisions(),
  ]);
  const { topicsData: pitTopics, signalMetaByCode } = buildPointInTimeTopics({
    topicsData,
    lifecycleStore,
    historyStore,
    decisionsStore,
    tradingDays: sortedCal,
    asOfDate: cleanAsOf,
    maxIdleTradingDays: MAX_IDLE_TRADING_DAYS,
  });
  return {
    asOfDate: cleanAsOf,
    topicsData: pitTopics,
    conceptRegistry,
    signalMetaByCode,
    poolMode: "live",
  };
}

async function listParquetsUpTo(targetDate, limit = 32) {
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

async function findRecentLimitUpDatesForStock(code, asOfDate, stockName = "") {
  const parquets = await listParquetsUpTo(asOfDate, 32);
  if (!parquets.length) return [];
  const normCode = normalizeCode(code);
  const pathsSql = parquets.map((p) => `'${p.path.replace(/'/g, "''")}'`).join(",");
  const rows = await new Promise((resolve) => {
    const db = new duckdb.Database(":memory:");
    const sql = `
      SELECT
        regexp_extract(filename, '([0-9]{8})\.parquet$', 1) AS trade_date,
        open, high, low, close, pre_close
      FROM read_parquet([${pathsSql}], filename=true)
      WHERE code = '${normCode}'
      ORDER BY trade_date ASC
    `;
    db.all(sql, (err, res) => {
      db.close();
      if (err) resolve([]);
      else resolve(res || []);
    });
  });
  const ratio = getLimitRatioPct(normCode, stockName);
  const hits = [];
  for (const r of rows) {
    const d = String(r.trade_date || "");
    const close = Number(r.close);
    const preClose = Number(r.pre_close);
    if (!/^\d{8}$/.test(d) || !Number.isFinite(close) || !Number.isFinite(preClose) || preClose <= 0) continue;
    if (isPriceLimitUp(close, preClose, ratio)) {
      hits.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
    }
  }
  return hits.sort((a, b) => b.localeCompare(a)).slice(0, 3);
}

/**
 * 解析单只股票截至 asOfDate 的所属大题材：
 * 1) 优先从点时题材树（含 <= asOfDate 的历史异动重放）毫秒级读取；
 * 2) 若缺失且 autoBackfill=true，则自动检索该股在 <= asOfDate 前 30 个交易日内最近的涨停日（绝不看未来日期！）
 *    拉取同花顺异动原因并执行 AI 归类补齐。
 */
export async function resolveStockTopicsAsOfDate({ code, asOfDate = "", autoBackfill = true } = {}) {
  const normCode = normalizeCode(code);
  if (!/^\d{6}$/.test(normCode)) {
    return { ok: false, code: normCode, asOfDate, topics: [], autoFilled: false, matchedSignalDate: null };
  }
  const pit = await loadPointInTimeTopics(asOfDate);
  let topics = extractStockTopicsFromTree(pit.topicsData, normCode, pit.signalMetaByCode);
  if (topics.length > 0 || !autoBackfill || !/^\d{4}-\d{2}-\d{2}$/.test(pit.asOfDate)) {
    return {
      ok: true,
      code: normCode,
      asOfDate: pit.asOfDate,
      topics,
      autoFilled: false,
      matchedSignalDate: topics[0]?.signalDate || null,
    };
  }

  // 查找 <= asOfDate 前 30 个交易日内最近的涨停日期（从新到旧）
  const sectorMapData = await readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] });
  const hitStock = (sectorMapData?.stocks || []).find((s) => normalizeCode(s?.code) === normCode);
  const stockName = String(hitStock?.name || "").trim();
  const limitDates = await findRecentLimitUpDatesForStock(normCode, pit.asOfDate, stockName);
  const candidateDates = limitDates.length > 0 ? limitDates : [pit.asOfDate];

  const historyRaw = await readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} });
  const historyStore = { version: 1, byDate: structuredClone(historyRaw?.byDate || {}) };
  let matchedSignalDate = null;
  let historyDirty = false;

  for (const d of candidateDates) {
    if (d > pit.asOfDate) continue; // 严防未来函数
    const { map: reasonMap, dirty } = await getThsReasonMapForDate(d, historyStore);
    if (dirty) historyDirty = true;
    const hit = reasonMap.get(normCode);
    if (hit?.reason) {
      matchedSignalDate = d;
      break;
    }
  }
  if (historyDirty) {
    saveThsReasonHistoryAtomic(historyStore);
  }

  if (!matchedSignalDate) {
    return {
      ok: true,
      code: normCode,
      asOfDate: pit.asOfDate,
      topics: [],
      autoFilled: false,
      matchedSignalDate: null,
    };
  }

  await runAutoAiClassify({
    dates: [matchedSignalDate],
    codesByDate: new Map([[matchedSignalDate, [normCode]]]),
    onlyUnclassified: false,
    maxTotalStocks: 1,
  }).catch(() => null);

  const refreshedPit = await loadPointInTimeTopics(pit.asOfDate);
  topics = extractStockTopicsFromTree(refreshedPit.topicsData, normCode, refreshedPit.signalMetaByCode);
  return {
    ok: true,
    code: normCode,
    asOfDate: pit.asOfDate,
    topics,
    autoFilled: topics.length > 0,
    matchedSignalDate,
  };
}
