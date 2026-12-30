import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { topicCalendar } from "./topic-calendar.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { topicId } from "../app/lib/topicTree.js";
import {
  applyClassificationToTopics,
  checkDeepSeekBalance,
  classifyStockWithAI,
  determineMembershipKind,
  loadAiDecisions,
  loadTopicLifecycle,
  pruneExpiredTransientMembers,
  reconcileTransientOnNewSignal,
  saveAiDecisionsAtomic,
  saveCustomTopicsAtomic,
  saveTopicLifecycleAtomic,
} from "./ai-topic-classifier.js";
import {
  ensureConceptConstituents,
  fetchStockQqConcepts,
  loadConceptRegistry,
  persistConceptRegistry,
} from "./concept-registry.js";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";

const ROOT = process.cwd();
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
export const THS_REASON_HISTORY_PATH = path.join(ROOT, "data", "ths_reason_history.json");
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);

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
export async function runAutoAiClassify({
  dates = [],
  codesByDate = null,
  onlyUnclassified = true,
  maxTotalStocks = 60,
  reasonOverrides = null,
} = {}) {
  return runSerialized(async () => {
    return runDailyMarketTask(async () => {
      const cal = await topicCalendar().catch(() => ({ days: [] }));
      const sortedCal = [...(cal.days || [])].sort();
      const latestDay = sortedCal.at(-1) || "";
      const targetDates = [...new Set(
        (Array.isArray(dates) && dates.length ? dates : [latestDay])
          .map((d) => String(d || "").trim())
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
      )];

      const [topicsRaw, sectorMapData, decisionsStore, conceptRegistry, historyRaw, lifecycleRaw] = await Promise.all([
        readJsonMemo(CUSTOM_TOPICS_PATH, { version: 1, revision: "initial", topics: [] }),
        readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
        loadAiDecisions(),
        loadConceptRegistry(),
        readJsonMemo(THS_REASON_HISTORY_PATH, { version: 1, byDate: {} }),
        loadTopicLifecycle(),
      ]);

      const topicsData = structuredClone(topicsRaw);
      const historyStore = { version: 1, byDate: structuredClone(historyRaw?.byDate || {}) };
      const lifecycleStore = { version: 1, members: structuredClone(lifecycleRaw?.members || {}) };
      const classifiedSet = collectClassifiedCodes(topicsData);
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

        const needCodes = candidateCodes.filter((code) => {
          if (targetMap.has(code)) return false;
          if (onlyUnclassified && classifiedSet.has(code)) return false;
          return true;
        });
        if (!needCodes.length) continue;

        const { map: reasonMap, dirty } = await getThsReasonMapForDate(targetDate, historyStore);
        if (dirty) historyDirty = true;

        // 规则 A：对本日期触发异动的已归类 transient 股票检查是否不再提及旧题材，若是则自动剔除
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
      const currentDateForPrune = orderedDates[0] || latestDay;
      if (!targets.length) {
        const exp = pruneExpiredTransientMembers({
          topicsData,
          lifecycleStore,
          tradingDays: sortedCal,
          currentDate: currentDateForPrune,
          maxIdleTradingDays: 30,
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

        // 先执行规则 A（异动换线移除旧 transient 题材）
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

        const applyRes = applyClassificationToTopics(topicsData, decision, item);
        if (applyRes.changed) topicsChanged = true;
        if (applyRes.createdRoot && !createdRoots.includes(decision.rootTopic)) {
          createdRoots.push(decision.rootTopic);
          if (!existingRoots.includes(decision.rootTopic)) existingRoots.push(decision.rootTopic);
        }
        if (applyRes.createdSubGroup && decision.subGroup) {
          createdSubGroups.push(`${decision.rootTopic} / ${decision.subGroup}`);
        }
        const cKey = `${decision.rootTopic}|${decision.conceptName || decision.rootTopic}`;
        if (!conceptsToSync.has(cKey)) {
          conceptsToSync.set(cKey, {
            conceptName: decision.conceptName || decision.rootTopic,
            sampleCode: item.code,
            rootTopicTitle: decision.rootTopic,
            stockConcepts: qqConceptsRaw,
          });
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
        });
        if (syncRes.updated) registryDirty = true;
        if (syncRes.quotaWarning && !quotaWarning) quotaWarning = syncRes.quotaWarning;
        if (syncRes.ok) {
          syncedConcepts.push({
            rootTopic: req.rootTopicTitle,
            conceptName: syncRes.conceptName,
            membersCount: syncRes.membersCount,
          });
        }
      }
      if (registryDirty) {
        persistConceptRegistry(conceptRegistry);
      }

      for (const out of itemsOut) {
        if (out.status !== "classified") continue;
        const kind = determineMembershipKind({
          code: out.code,
          rootTopic: out.rootTopic,
          conceptRegistry,
          sectorMapData,
        });
        out.membershipKind = kind;
        const lcKey = `${out.code}|${out.rootTopic}`;
        const prev = lifecycleStore.members[lcKey];
        lifecycleStore.members[lcKey] = {
          code: out.code,
          name: out.name,
          rootTopic: out.rootTopic,
          subGroup: out.subGroup || null,
          kind,
          firstSeenDate: prev?.firstSeenDate || out.date,
          lastSignalDate: prev?.lastSignalDate && prev.lastSignalDate > out.date ? prev.lastSignalDate : out.date,
          lastReason: out.rawReason || prev?.lastReason || "",
        };
        lifecycleChanged = true;
      }

      // 规则 B：清理超过 30 个交易日未再异动的短期炒作股
      const exp = pruneExpiredTransientMembers({
        topicsData,
        lifecycleStore,
        tradingDays: sortedCal,
        currentDate: currentDateForPrune,
        maxIdleTradingDays: 30,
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
      if (decisionsChanged) {
        saveAiDecisionsAtomic(decisionsStore);
      }
      if (lifecycleChanged) {
        saveTopicLifecycleAtomic(lifecycleStore);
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
