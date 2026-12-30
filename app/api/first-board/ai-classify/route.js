import { NextResponse } from "next/server.js";
import { loadDailyMarket, runDailyMarketTask } from "../../daily-market/route.js";
import { topicCalendar } from "../../../../lib/topic-calendar.js";
import { readJsonMemo } from "../../../../lib/json-store.js";
import { normalizeCode } from "../../../lib/sectorSystem.js";
import { topicId } from "../../../lib/topicTree.js";
import {
  applyClassificationToTopics,
  checkDeepSeekBalance,
  classifyStockWithAI,
  loadAiDecisions,
  saveAiDecisionsAtomic,
  saveCustomTopicsAtomic,
} from "../../../../lib/ai-topic-classifier.js";
import {
  ensureConceptConstituents,
  fetchStockQqConcepts,
  loadConceptRegistry,
  persistConceptRegistry,
} from "../../../../lib/concept-registry.js";
import path from "node:path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ROOT = process.cwd();
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);

async function fetchThsReasonMap(dateStr) {
  const compact = String(dateStr || "").replace(/-/g, "");
  const map = new Map();
  if (!/^\d{8}$/.test(compact)) return map;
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
        if (/^\d{6}$/.test(code) && reason) {
          map.set(code, { reason, name: String(item?.name || "").trim() });
        }
      }
      const totalPages = Number(payload?.data?.page?.count || 1);
      if (page >= totalPages || list.length === 0) break;
    }
  } catch {
    // 忽略抓取异常
  }
  return map;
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

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const force = searchParams.get("refresh") === "1";
    const [balance, registry, decisions] = await Promise.all([
      checkDeepSeekBalance({ force }),
      loadConceptRegistry(),
      loadAiDecisions(),
    ]);
    return NextResponse.json({
      ok: true,
      ...balance,
      conceptCount: Object.keys(registry.concepts || {}).length,
      linkedTopicCount: Object.keys(registry.topicConceptLinks || {}).length,
      cachedDecisionCount: Object.keys(decisions.decisions || {}).length,
    });
  } catch (error) {
    return NextResponse.json({ error: `获取 AI 状态失败：${error.message}` }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const dateParam = String(body?.date || "").trim();
    const onlyUnclassified = body?.onlyUnclassified !== false;
    const targetCodesParam = Array.isArray(body?.codes)
      ? new Set(body.codes.map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c)))
      : null;

    const result = await runDailyMarketTask(async () => {
      const cal = await topicCalendar().catch(() => ({ days: [] }));
      const latestDay = cal.days?.length ? [...cal.days].sort().at(-1) : "";
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : latestDay;

      const [todayData, topicsRaw, sectorMapData, thsReasonMap, decisionsStore, conceptRegistry] = await Promise.all([
        targetDate ? loadDailyMarket(targetDate, { localOnly: true }) : Promise.resolve(null),
        readJsonMemo(CUSTOM_TOPICS_PATH, { version: 1, revision: "initial", topics: [] }),
        readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
        targetDate ? fetchThsReasonMap(targetDate) : Promise.resolve(new Map()),
        loadAiDecisions(),
        loadConceptRegistry(),
      ]);

      // 深拷贝以便安全原地修改后原子写回
      const topicsData = structuredClone(topicsRaw);
      const classifiedSet = collectClassifiedCodes(topicsData);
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

      // 构建待归类股票列表
      let targets = [];
      if (targetCodesParam && targetCodesParam.size > 0) {
        for (const code of targetCodesParam) {
          const ths = thsReasonMap.get(code);
          const name = ths?.name || stockNameMap.get(code) || code;
          const overrideReason = body?.reasonOverrides?.[code] || "";
          targets.push({ code, name, reasonType: overrideReason || ths?.reason || "" });
        }
      } else if (todayData && !todayData.error) {
        const sortedDays = [...(cal.days || [])].sort();
        const dayIdx = sortedDays.indexOf(todayData.date);
        const prevDate = dayIdx > 0 ? sortedDays[dayIdx - 1] : null;
        const prevData = prevDate ? await loadDailyMarket(prevDate, { localOnly: true }) : null;
        const prevLimitSet = new Set(
          (!prevData?.error && Array.isArray(prevData?.limitUpStocks))
            ? prevData.limitUpStocks.map((s) => normalizeCode(s.code))
            : [],
        );
        for (const s of todayData.limitUpStocks || []) {
          const code = normalizeCode(s.code);
          if (prevLimitSet.has(code)) continue;
          if (onlyUnclassified && classifiedSet.has(code)) continue;
          const ths = thsReasonMap.get(code);
          targets.push({
            code,
            name: String(s.name || ths?.name || stockNameMap.get(code) || code).trim(),
            reasonType: ths?.reason || "",
          });
        }
      }

      // 单次最多处理 40 只以防耗时过长
      targets = targets.slice(0, 40);
      if (!targets.length) {
        const balance = await checkDeepSeekBalance();
        return {
          ok: true,
          date: todayData?.date || targetDate,
          processedCount: 0,
          updatedTopicsCount: 0,
          createdRoots: [],
          createdSubGroups: [],
          syncedConcepts: [],
          items: [],
          balanceInfo: balance,
          quotaWarning: balance.quotaWarning,
        };
      }

      const existingRoots = listExistingRootTopics(topicsData);
      let quotaWarning = null;

      // 并发 4 路获取腾讯概念并执行 DeepSeek 归类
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

      // 写入自定义题材库与收集需拉取全量成分的概念
      let topicsChanged = false;
      let decisionsChanged = false;
      const createdRoots = [];
      const createdSubGroups = [];
      const itemsOut = [];
      const conceptsToSync = new Map();

      for (const { item, qqConceptsRaw, decision } of classifiedResults) {
        if (!decision?.rootTopic) {
          itemsOut.push({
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

      if (topicsChanged) {
        topicsData.revision = topicId();
        saveCustomTopicsAtomic(topicsData);
      }
      if (decisionsChanged) {
        saveAiDecisionsAtomic(decisionsStore);
      }

      // 同步拉取涉及概念的全量成分股（按串行/2路避免触发限流）
      const syncedConcepts = [];
      let registryDirty = false;
      for (const req of conceptsToSync.values()) {
        const syncRes = await ensureConceptConstituents({ ...req, registryState: conceptRegistry });
        if (syncRes.updated) registryDirty = true;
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

      const balanceInfo = await checkDeepSeekBalance({ force: decisionsChanged });
      return {
        ok: true,
        date: todayData?.date || targetDate,
        processedCount: targets.length,
        updatedTopicsCount: itemsOut.filter((x) => x.status === "classified").length,
        createdRoots,
        createdSubGroups,
        syncedConcepts,
        items: itemsOut,
        balanceInfo,
        quotaWarning: quotaWarning || balanceInfo.quotaWarning || null,
      };
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: `AI 智能归类失败：${error.message}` }, { status: 500 });
  }
}
