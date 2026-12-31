import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { loadDailyMarket, runDailyMarketTask } from "../daily-market/route.js";
import { invalidateJsonMemo, readJsonMemo } from "../../../lib/json-store.js";
import { topicCalendar } from "../../../lib/topic-calendar.js";
import { normalizeCode } from "../../lib/sectorSystem.js";
import { loadPointInTimeTopics } from "../../../lib/ai-auto-classify-service.js";
import { createNode, topicId, validateTopics } from "../../lib/topicTree.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ROOT = process.cwd();
const FIVE_MIN_DIR = path.join(ROOT, "5分钟数据");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
const UNCLASSIFIED_TOPIC_TITLE = "未分类题材库";
const EXCLUDED_ROOT_TITLES = new Set(["总结位"]);

const sectorLookupMemo = new WeakMap();
const thsReasonCache = new Map();
const THS_REASON_TTL_CLOSED_MS = 6 * 60 * 60 * 1000;
const THS_REASON_TTL_LIVE_MS = 90 * 1000;

async function fetchThsLimitUpReasons(dateStr, { forceRefresh = false, closingConfirmed = false } = {}) {
  const compact = String(dateStr || "").replace(/-/g, "");
  if (!/^\d{8}$/.test(compact)) return new Map();

  const now = Date.now();
  const cached = thsReasonCache.get(compact);
  const ttl = closingConfirmed ? THS_REASON_TTL_CLOSED_MS : THS_REASON_TTL_LIVE_MS;
  if (!forceRefresh && cached && now - cached.fetchedAt < ttl) {
    return cached.map;
  }

  const map = new Map();
  try {
    const headers = {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Referer: "https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html",
      Accept: "application/json, text/plain, */*",
    };
    const fields = "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004";
    for (let page = 1; page <= 5; page += 1) {
      const url = `https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=${page}&limit=200&field=${fields}&filter=HS,GEM2STAR&date=${compact}&order_field=330324&order_type=0`;
      const res = await fetch(url, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      const data = payload?.data || {};
      const list = Array.isArray(data.info) ? data.info : [];
      for (const item of list) {
        const code = normalizeCode(item?.code);
        const reason = String(item?.reason_type || "").trim();
        if (/^\d{6}$/.test(code) && reason) {
          map.set(code, reason);
        }
      }
      const totalPages = Number(data?.page?.count || 1);
      if (page >= totalPages || list.length === 0) break;
    }
    if (map.size > 0 || !cached) {
      thsReasonCache.set(compact, { map, fetchedAt: now });
      return map;
    }
    return cached.map;
  } catch {
    return cached?.map || new Map();
  }
}

function readCustomTopics() {
  try {
    const raw = JSON.parse(readFileSync(CUSTOM_TOPICS_PATH, "utf8"));
    const saved = validateTopics(raw);
    if (!saved.revision || typeof saved.revision !== "string") {
      throw new Error("题材存档缺少版本号");
    }
    return saved;
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, revision: "initial", topics: [] };
    }
    throw error;
  }
}

function writeCustomTopicsAtomic(topics) {
  const next = {
    version: 1,
    revision: topicId(),
    topics,
  };
  validateTopics(next);
  mkdirSync(path.dirname(CUSTOM_TOPICS_PATH), { recursive: true });
  if (existsSync(CUSTOM_TOPICS_PATH)) {
    copyFileSync(CUSTOM_TOPICS_PATH, `${CUSTOM_TOPICS_PATH}.backup`);
  }
  const tmpPath = `${CUSTOM_TOPICS_PATH}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(next), "utf8");
  renameSync(tmpPath, CUSTOM_TOPICS_PATH);
  invalidateJsonMemo(CUSTOM_TOPICS_PATH);
  return next.revision;
}

async function listAvailableParquetDates(limit = 60) {
  const found = new Set();
  try {
    const entries = await readdir(FIVE_MIN_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\d{4}$/.test(entry.name)) continue;
      const yearDir = path.join(FIVE_MIN_DIR, entry.name);
      const files = await readdir(yearDir).catch(() => []);
      for (const name of files) {
        const m = name.match(/^(\d{4})(\d{2})(\d{2})\.parquet$/);
        if (m) found.add(`${m[1]}-${m[2]}-${m[3]}`);
      }
    }
  } catch {
    // 忽略目录扫描异常
  }
  return [...found].sort((a, b) => b.localeCompare(a)).slice(0, limit);
}

function findPreviousTradingDay(targetDate, calendarDays, availableDates) {
  if (Array.isArray(calendarDays) && calendarDays.length > 0) {
    const sorted = [...calendarDays].sort();
    const idx = sorted.indexOf(targetDate);
    if (idx > 0) return sorted[idx - 1];
    const older = sorted.filter((d) => d < targetDate);
    if (older.length > 0) return older[older.length - 1];
  }
  const fallback = (availableDates || []).filter((d) => d < targetDate);
  return fallback[0] || null;
}

async function loadSectorLookup() {
  try {
    const payload = await readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] });
    const cached = sectorLookupMemo.get(payload);
    if (cached) return cached;
    const map = new Map();
    for (const stock of payload?.stocks || []) {
      const code = normalizeCode(stock.code);
      if (!/^\d{6}$/.test(code)) continue;
      const firstCls = (stock.classifications || [])[0] || {};
      const parts = [
        stock.primary_sector || firstCls.primary_sector || "",
        firstCls.secondary_sector || "",
        (firstCls.tertiary_sectors || [])[0] || "",
      ].filter(Boolean);
      map.set(code, parts.join(" / "));
    }
    sectorLookupMemo.set(payload, map);
    return map;
  } catch {
    return new Map();
  }
}

function buildTopicIndex(topicsData) {
  const stockToTopics = new Map();
  const parkedUnclassifiedSet = new Set();
  const topicOptions = [];

  for (const root of topicsData?.topics || []) {
    if (!root || root.dynamic) continue;
    const rootTitle = String(root.title || "").trim();
    if (EXCLUDED_ROOT_TITLES.has(rootTitle)) continue;

    if (rootTitle === UNCLASSIFIED_TOPIC_TITLE) {
      const walkParked = (node) => {
        if (node.node_type === "stock" && node.stock_code) {
          parkedUnclassifiedSet.add(normalizeCode(node.stock_code));
        }
        for (const child of node.children || []) walkParked(child);
      };
      walkParked(root);
      continue;
    }

    const subfolders = [];
    const walkTopic = (node, pathTitles) => {
      if (node.node_type === "stock" && node.stock_code) {
        const code = normalizeCode(node.stock_code);
        if (/^\d{6}$/.test(code)) {
          if (!stockToTopics.has(code)) stockToTopics.set(code, []);
          stockToTopics.get(code).push({
            topicId: root.id,
            topicTitle: rootTitle,
            subPath: pathTitles,
          });
        }
        return;
      }
      if (node !== root && node.node_type === "text") {
        const nextPath = [...pathTitles, String(node.title || "").trim()].filter(Boolean);
        subfolders.push({
          id: node.id,
          title: String(node.title || "").trim(),
          path: nextPath.join(" / "),
        });
        for (const child of node.children || []) walkTopic(child, nextPath);
      } else {
        for (const child of node.children || []) walkTopic(child, pathTitles);
      }
    };
    walkTopic(root, []);

    topicOptions.push({
      id: root.id,
      title: rootTitle,
      subfolders,
    });
  }

  // 对同一股票在同一题材内的多次引用做去重
  for (const [code, hits] of stockToTopics.entries()) {
    const byTopic = new Map();
    for (const hit of hits) {
      if (!byTopic.has(hit.topicId)) {
        byTopic.set(hit.topicId, { ...hit, subPaths: hit.subPath.length ? [hit.subPath.join(" / ")] : [] });
      } else if (hit.subPath.length) {
        const joined = hit.subPath.join(" / ");
        const cur = byTopic.get(hit.topicId);
        if (!cur.subPaths.includes(joined)) cur.subPaths.push(joined);
      }
    }
    stockToTopics.set(
      code,
      [...byTopic.values()].map((item) => ({
        topicId: item.topicId,
        topicTitle: item.topicTitle,
        subPath: item.subPaths.join("、"),
      })),
    );
  }

  return { stockToTopics, parkedUnclassifiedSet, topicOptions };
}

function findNodeById(node, targetId) {
  if (node.id === targetId) return node;
  for (const child of node.children || []) {
    const found = findNodeById(child, targetId);
    if (found) return found;
  }
  return null;
}

function findNodePath(root, targetId, trail = []) {
  for (const child of root?.children || []) {
    if (child.node_type !== "text") continue;
    const nextTrail = [...trail, String(child.title || "").trim()].filter(Boolean);
    if (child.id === targetId) return nextTrail.join(" / ");
    const nested = findNodePath(child, targetId, nextTrail);
    if (nested) return nested;
  }
  return "";
}

function topicContainsCode(node, code) {
  if (node.node_type === "stock" && normalizeCode(node.stock_code) === code) return true;
  for (const child of node.children || []) {
    if (topicContainsCode(child, code)) return true;
  }
  return false;
}

function removeCodeFromTree(node, code) {
  if (!Array.isArray(node.children)) return false;
  let removed = false;
  const nextChildren = [];
  for (const child of node.children) {
    if (child.node_type === "stock" && normalizeCode(child.stock_code) === code) {
      removed = true;
      continue;
    }
    if (removeCodeFromTree(child, code)) removed = true;
    nextChildren.push(child);
  }
  if (removed) {
    node.children = nextChildren;
    node.updated_at = new Date().toISOString();
  }
  return removed;
}

function formatStock(raw, sectorLookup, stockToTopics, parkedUnclassifiedSet, reasonMap) {
  const code = normalizeCode(raw.code);
  const price = Number(raw.price);
  const preClose = Number(raw.preClose);
  const open = Number(raw.open);
  const high = Number(raw.high);
  const low = Number(raw.low);
  const amount = Number(raw.amount) || 0;
  const changePct = Number(raw.changePct);
  const topics = stockToTopics.get(code) || [];

  return {
    code,
    name: String(raw.name || "").trim() || code,
    price: Number.isFinite(price) ? Number(price.toFixed(2)) : null,
    preClose: Number.isFinite(preClose) ? Number(preClose.toFixed(2)) : null,
    open: Number.isFinite(open) ? Number(open.toFixed(2)) : null,
    high: Number.isFinite(high) ? Number(high.toFixed(2)) : null,
    low: Number.isFinite(low) ? Number(low.toFixed(2)) : null,
    changePct: Number.isFinite(changePct) ? Number(changePct.toFixed(2)) : null,
    vol: Number(raw.vol) || 0,
    amount,
    amountYi: Number((amount / 1e8).toFixed(2)),
    limitType: raw.limitType || "10cm",
    tradeTime: raw.tradeTime || "",
    sectorHint: sectorLookup.get(code) || raw.primary_sector || "",
    limitUpReason: reasonMap?.get(code) || "",
    topics,
    inUnclassifiedTopicNode: parkedUnclassifiedSet.has(code),
  };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = (searchParams.get("date") || "").trim();
    const refresh = searchParams.get("refresh") === "1";

    return await runDailyMarketTask(async () => {
    const [availableDates, cal] = await Promise.all([
      listAvailableParquetDates(60),
      topicCalendar().catch(() => ({ days: [] })),
    ]);
    const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : availableDates[0] || "";

    const todayData = await loadDailyMarket(requestedDate || undefined, {
      localOnly: !refresh && Boolean(requestedDate && availableDates.includes(requestedDate)),
    });
    if (todayData?.error) {
      return NextResponse.json({ error: todayData.error }, { status: todayData.status || 400 });
    }

    const prevDate = findPreviousTradingDay(todayData.date, cal.days, availableDates);
    const loadPrev = async () => {
      if (!prevDate) return null;
      let data = await loadDailyMarket(prevDate, { localOnly: true });
      if (data?.error || !data?.limitUpStocks) {
        data = await loadDailyMarket(prevDate, { localOnly: false });
      }
      return data;
    };

    const [prevData, pitTopicsRes, sectorLookup, reasonMap] = await Promise.all([
      loadPrev(),
      loadPointInTimeTopics(todayData.date),
      loadSectorLookup(),
      fetchThsLimitUpReasons(todayData.date, {
        forceRefresh: refresh,
        closingConfirmed: Boolean(todayData.snapshot?.closing_confirmed),
      }),
    ]);
    const topicsRaw = pitTopicsRes.topicsData;

    let prevLimitSet = new Set();
    let prevDateUsed = prevDate;
    let prevWarning = "";
    if (prevDate) {
      if (!prevData?.error && Array.isArray(prevData?.limitUpStocks)) {
        prevLimitSet = new Set(prevData.limitUpStocks.map((s) => normalizeCode(s.code)));
        prevDateUsed = prevData.date || prevDate;
      } else {
        prevWarning = `未能获取前一交易日（${prevDate}）涨停数据，当前列表暂按全部涨停展示`;
      }
    } else {
      prevWarning = "未找到前一交易日，当前列表暂按全部涨停展示";
    }

    const topicsData = validateTopics(topicsRaw);
    const { stockToTopics, parkedUnclassifiedSet, topicOptions } = buildTopicIndex(topicsData);

    const allLimitUps = todayData.limitUpStocks || [];
    const firstBoardRaw = [];
    const continuousRaw = [];
    for (const s of allLimitUps) {
      const code = normalizeCode(s.code);
      if (prevLimitSet.has(code)) continuousRaw.push(s);
      else firstBoardRaw.push(s);
    }

    const firstBoards = firstBoardRaw.map((s) => formatStock(s, sectorLookup, stockToTopics, parkedUnclassifiedSet, reasonMap));
    const continuousBoards = continuousRaw
      .map((s) => formatStock(s, sectorLookup, stockToTopics, parkedUnclassifiedSet, reasonMap))
      .sort((a, b) => (b.amount || 0) - (a.amount || 0));

    const groupMap = new Map();
    const unclassifiedStocks = [];
    let classifiedCount = 0;

    for (const stock of firstBoards) {
      if (!stock.topics.length) {
        unclassifiedStocks.push(stock);
        continue;
      }
      classifiedCount += 1;
      for (const hit of stock.topics) {
        if (!groupMap.has(hit.topicId)) {
          groupMap.set(hit.topicId, {
            topicId: hit.topicId,
            topicTitle: hit.topicTitle,
            stocks: [],
          });
        }
        groupMap.get(hit.topicId).stocks.push({
          ...stock,
          matchedSubPath: hit.subPath || "",
        });
      }
    }

    const classifiedGroups = [...groupMap.values()]
      .map((g) => {
        g.stocks.sort((a, b) => (b.amount || 0) - (a.amount || 0));
        const totalAmountYi = Number(g.stocks.reduce((sum, s) => sum + (s.amountYi || 0), 0).toFixed(2));
        return {
          topicId: g.topicId,
          topicTitle: g.topicTitle,
          count: g.stocks.length,
          totalAmountYi,
          stocks: g.stocks,
        };
      })
      .sort((a, b) => b.count - a.count || b.totalAmountYi - a.totalAmountYi);

    unclassifiedStocks.sort((a, b) => (b.changePct || 0) - (a.changePct || 0) || (b.amount || 0) - (a.amount || 0));

    const boardCounts = { "10cm": 0, "20cm": 0, "30cm": 0 };
    for (const s of firstBoards) {
      boardCounts[s.limitType] = (boardCounts[s.limitType] || 0) + 1;
    }

    return NextResponse.json({
      date: todayData.date,
      prevDate: prevDateUsed,
      warning: prevWarning || null,
      source: todayData.source || "",
      snapshot: todayData.snapshot || null,
      availableDates,
      summary: {
        totalLimitUpCount: allLimitUps.length,
        firstBoardCount: firstBoards.length,
        continuousBoardCount: continuousBoards.length,
        classifiedCount,
        classifiedTopicCount: classifiedGroups.length,
        unclassifiedCount: unclassifiedStocks.length,
        boardCounts,
      },
      topicOptions,
      classifiedGroups,
      unclassifiedStocks,
      continuousBoards,
    });
    });
  } catch (error) {
    return NextResponse.json({ error: `首板展示加载失败：${error.message}` }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || "").trim();

    if (action === "classify") {
      const code = normalizeCode(body.code);
      const name = String(body.name || "").trim() || code;
      const targetTopicId = String(body.topicId || "").trim();
      const subNodeId = String(body.subNodeId || "").trim();
      const newTopicTitle = String(body.newTopicTitle || "").trim();

      if (!/^\d{6}$/.test(code)) {
        return NextResponse.json({ error: "股票代码无效" }, { status: 400 });
      }
      if (!targetTopicId && !newTopicTitle) {
        return NextResponse.json({ error: "请选择目标题材或输入新题材名称" }, { status: 400 });
      }

      const data = readCustomTopics();
      const topics = data.topics;
      let topicNode = null;

      if (newTopicTitle) {
        if (newTopicTitle === UNCLASSIFIED_TOPIC_TITLE || EXCLUDED_ROOT_TITLES.has(newTopicTitle)) {
          return NextResponse.json({ error: `不能使用保留名称「${newTopicTitle}」` }, { status: 400 });
        }
        topicNode = topics.find((t) => !t.dynamic && String(t.title || "").trim() === newTopicTitle);
        if (!topicNode) {
          topicNode = createNode(newTopicTitle, "text", null);
          topics.push(topicNode);
        }
      } else {
        topicNode = topics.find((t) => t.id === targetTopicId && !t.dynamic);
      }

      if (!topicNode) {
        return NextResponse.json({ error: "未找到目标题材" }, { status: 404 });
      }

      let destNode = topicNode;
      if (subNodeId) {
        const sub = findNodeById(topicNode, subNodeId);
        if (sub && sub.node_type === "text") destNode = sub;
      }

      const now = new Date().toISOString();
      let alreadyExisted = false;
      if (topicContainsCode(topicNode, code)) {
        alreadyExisted = true;
      } else {
        destNode.children.push(createNode(name, "stock", code));
        destNode.collapsed = false;
        destNode.updated_at = now;
        topicNode.updated_at = now;
      }

      // 归类成功后，自动从「未分类题材库」节点中移除该股票
      const parkedRoot = topics.find((t) => !t.dynamic && String(t.title || "").trim() === UNCLASSIFIED_TOPIC_TITLE);
      if (parkedRoot) {
        removeCodeFromTree(parkedRoot, code);
      }

      writeCustomTopicsAtomic(topics);
      const { topicOptions } = buildTopicIndex({ topics });
      const destSubPath = destNode === topicNode ? "" : findNodePath(topicNode, destNode.id) || destNode.title;
      return NextResponse.json({
        ok: true,
        alreadyExisted,
        code,
        name,
        topicId: topicNode.id,
        topicTitle: topicNode.title,
        destTitle: destNode === topicNode ? "" : destNode.title,
        destSubPath,
        topicOptions,
      });
    }

    if (action === "park_unclassified") {
      const inputStocks = Array.isArray(body.stocks) ? body.stocks : [];
      if (!inputStocks.length) {
        return NextResponse.json({ ok: true, addedCount: 0, message: "没有需要同步的未分类股票" });
      }

      const data = readCustomTopics();
      const topics = data.topics;
      const { stockToTopics, parkedUnclassifiedSet } = buildTopicIndex(data);

      let parkedRoot = topics.find((t) => !t.dynamic && String(t.title || "").trim() === UNCLASSIFIED_TOPIC_TITLE);
      if (!parkedRoot) {
        parkedRoot = createNode(UNCLASSIFIED_TOPIC_TITLE, "text", null);
        topics.push(parkedRoot);
      }

      let addedCount = 0;
      const now = new Date().toISOString();
      for (const item of inputStocks) {
        const code = normalizeCode(item?.code);
        const name = String(item?.name || "").trim() || code;
        if (!/^\d{6}$/.test(code)) continue;
        if (stockToTopics.has(code)) continue;
        if (parkedUnclassifiedSet.has(code)) continue;
        parkedRoot.children.push(createNode(name, "stock", code));
        parkedUnclassifiedSet.add(code);
        addedCount += 1;
      }

      if (addedCount > 0) {
        parkedRoot.updated_at = now;
        writeCustomTopicsAtomic(topics);
      }

      return NextResponse.json({
        ok: true,
        addedCount,
        topicId: parkedRoot.id,
        topicTitle: parkedRoot.title,
        parkedCodes: [...parkedUnclassifiedSet],
      });
    }

    return NextResponse.json({ error: `不支持的操作类型：${action}` }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: `操作失败：${error.message}` }, { status: 500 });
  }
}
