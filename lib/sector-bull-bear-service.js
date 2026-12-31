import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { loadDailyMarket, runDailyMarketTask } from "../app/api/daily-market/route.js";
import { readJsonMemo, statSignature } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import {
  BULL_BEAR_VERSION,
  buildUnifiedSectorIndex,
  extractStockMetrics,
  scorePoolBullBear,
} from "./sector-bull-bear.js";
import { CONCEPT_REGISTRY_PATH, loadConceptRegistry } from "./concept-registry.js";
import { getPointInTimeTopicsSignature, loadPointInTimeTopics } from "./ai-auto-classify-service.js";

const require = createRequire(path.join(process.cwd(), "package.json"));
const duckdb = require("duckdb");

const ROOT = process.cwd();
const FIVE_MIN_DIR = path.join(ROOT, "5分钟数据");
const INTRADAY_DIR = path.join(ROOT, "data", "intraday_5m");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");

const CONTEXT_LRU_LIMIT = 6;
const contextMemo = new Map();

const thsPoolMemo = new Map();
const THS_TTL_HISTORICAL_MS = 6 * 60 * 60 * 1000;
const THS_TTL_TODAY_MS = 90 * 1000;

function touchMemo(map, key, val, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    map.delete(map.keys().next().value);
  }
}

function getTodayCstDate() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function listParquetFilesUpTo(targetDate, limit = 22) {
  const targetCompact = String(targetDate || "").replace(/-/g, "");
  const items = [];
  let entries;
  try {
    entries = await readdir(FIVE_MIN_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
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

async function queryAllMarketBarsViaDuckDb(filePaths) {
  if (!filePaths.length) return new Map();
  const db = new duckdb.Database(":memory:");
  try {
    const filePlaceholders = filePaths.map(() => "?").join(",");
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
    const rows = await new Promise((resolve, reject) => {
      db.all(sql, ...filePaths, (err, res) => (err ? reject(err) : resolve(res)));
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

async function fetchThsLimitUpPool(dateStr) {
  const compact = String(dateStr || "").replace(/-/g, "");
  if (!/^\d{8}$/.test(compact)) return new Map();

  const isHistorical = dateStr < getTodayCstDate();
  const cached = thsPoolMemo.get(compact);
  const ttl = isHistorical ? THS_TTL_HISTORICAL_MS : THS_TTL_TODAY_MS;
  if (cached && Date.now() - cached.fetchedAt < ttl) {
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
      const url = `https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=${page}&limit=200&field=${fields}&filter=HS,GEM2STAR&date=${compact}&order_field=330323&order_type=1`;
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
        if (/^\d{6}$/.test(code)) {
          map.set(code, item);
        }
      }
      const totalPages = Number(data?.page?.count || 1);
      if (page >= totalPages || list.length === 0) break;
    }
    if (map.size > 0 || !cached) {
      thsPoolMemo.set(compact, { map, fetchedAt: Date.now() });
      return map;
    }
    return cached.map;
  } catch {
    return cached?.map || new Map();
  }
}

async function readIntradayBars(dateStr, code) {
  const filePath = path.join(INTRADAY_DIR, dateStr, `${normalizeCode(code)}.json`);
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8"));
    return Array.isArray(raw?.bars) ? raw.bars : null;
  } catch {
    return null;
  }
}

function summarizeBriefItem(item) {
  return {
    code: item.code,
    name: item.name,
    side: item.side,
    totalScore: item.totalScore,
    rawScore: item.rawScore ?? item.totalScore,
    weightFactor: item.weightFactor ?? 1,
    tier: item.tier,
    patternLabel: item.patternLabel,
    tags: item.tags,
    matchedGroups: item.matchedGroups,
    dimensions: item.dimensions,
    metrics: {
      pct: item.metrics.pct,
      openPct: item.metrics.openPct,
      highPct: item.metrics.highPct,
      lowPct: item.metrics.lowPct,
      close: item.metrics.close,
      drawdownFromHigh: item.metrics.drawdownFromHigh,
      upperShadowPct: item.metrics.upperShadowPct,
      amountYi: item.metrics.amountYi,
      limitRatio: item.metrics.limitRatio,
      is20cm: item.metrics.is20cm,
      isLimitUp: item.metrics.isLimitUp,
      isLimitDown: item.metrics.isLimitDown,
      isBrokenBoard: item.metrics.isBrokenBoard,
      isOneWordUp: item.metrics.isOneWordUp,
      todayConsecutiveLimitUps: item.metrics.todayConsecutiveLimitUps,
      prevConsecutiveLimitUps: item.metrics.prevConsecutiveLimitUps,
      prevGain5: item.metrics.prevGain5,
      gain3: item.metrics.gain3,
      gain5: item.metrics.gain5,
      volRatio5: item.metrics.volRatio5,
      recentBearDays3: item.metrics.recentBearDays3,
      sealTimeStr: item.metrics.sealTimeStr,
      openNum: item.metrics.openNum,
      highDays: item.metrics.highDays,
      reasonType: item.metrics.reasonType,
      turnoverPct: item.metrics.turnoverPct,
      circMvYi: item.metrics.circMvYi,
    },
  };
}

/**
 * 加载某交易日的全市场多空评分上下文（LRU 内存缓存，按行情/题材/产业签名自动失效）。
 */
export async function loadMarketBullBearContext(dateParam = "") {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam || "").trim())
    ? String(dateParam).trim()
    : "";
  const parquetList = await listParquetFilesUpTo(cleanDate || "9999-12-31", 22);
  if (!parquetList.length) {
    throw new Error("本地暂无可用行情 Parquet 文件");
  }
  const targetDate = parquetList.at(-1).date;
  const latestFile = parquetList.at(-1);

  const [latestSig, topicsSig, sectorSig, conceptSig] = await Promise.all([
    statSignature(latestFile.path),
    getPointInTimeTopicsSignature(targetDate),
    statSignature(STOCK_SECTOR_MAP_PATH),
    statSignature(CONCEPT_REGISTRY_PATH),
  ]);
  const thsBucket = targetDate < getTodayCstDate() ? "hist" : String(Math.floor(Date.now() / THS_TTL_TODAY_MS));
  const memoKey = `${BULL_BEAR_VERSION}|${targetDate}|${parquetList.length}|${latestSig}|${topicsSig}|${sectorSig}|${conceptSig}|${thsBucket}`;
  const cached = contextMemo.get(memoKey);
  if (cached) {
    touchMemo(contextMemo, memoKey, cached, CONTEXT_LRU_LIMIT);
    return cached;
  }

  const context = await runDailyMarketTask(async () => {
    const [barsByCode, pitTopicsRes, sectorMapData, thsMap, dailyMarket] = await Promise.all([
      queryAllMarketBarsViaDuckDb(parquetList.map((f) => f.path)),
      loadPointInTimeTopics(targetDate),
      readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      fetchThsLimitUpPool(targetDate),
      loadDailyMarket(targetDate, { localOnly: true }).catch(() => null),
    ]);
    const topicsData = pitTopicsRes.topicsData;
    const conceptRegistry = pitTopicsRes.conceptRegistry;

    const index = buildUnifiedSectorIndex(topicsData, sectorMapData, conceptRegistry);
    const nameMap = new Map(index.codeToName);
    const fallbackAmountMap = new Map();

    if (dailyMarket && !dailyMarket.error) {
      for (const s of dailyMarket.stocks || []) {
        const code = normalizeCode(s?.code);
        if (!code) continue;
        if (s?.name) nameMap.set(code, String(s.name).trim());
        if (Number(s?.amount) > 0) fallbackAmountMap.set(code, Number(s.amount));
      }
      for (const s of dailyMarket.limitUpStocks || []) {
        const code = normalizeCode(s?.code);
        if (!code) continue;
        if (s?.name) nameMap.set(code, String(s.name).trim());
        if (Number(s?.amount) > 0 && !fallbackAmountMap.has(code)) {
          fallbackAmountMap.set(code, Number(s.amount));
        }
      }
    }
    for (const [code, item] of thsMap.entries()) {
      if (item?.name) nameMap.set(code, String(item.name).trim());
    }

    // 第一遍提取全市场基础指标（仅对当日确实存在 K 线的标的）
    const metricsByCode = new Map();
    const needIntradayFallback = [];

    for (const [code, rawBars] of barsByCode.entries()) {
      const lastBarDate = String(rawBars.at(-1)?.date || "");
      const targetCompact = targetDate.replace(/-/g, "");
      if (lastBarDate !== targetCompact) continue;

      const name = nameMap.get(code) || code;
      const thsItem = thsMap.get(code) || null;
      const fallbackAmount = fallbackAmountMap.get(code) || 0;
      const metrics = extractStockMetrics({ code, name, rawBars, thsItem, fallbackAmount });
      if (!metrics) continue;
      metricsByCode.set(code, metrics);

      if (metrics.isLimitUp && metrics.sealMinute === null) {
        needIntradayFallback.push({ code, name, rawBars, thsItem, fallbackAmount });
      }
    }

    // 对缺失同花顺封板时间的涨停股读取本地 5 分钟分时补充
    if (needIntradayFallback.length > 0 && needIntradayFallback.length <= 150) {
      const enriched = await Promise.all(
        needIntradayFallback.map(async (item) => {
          const intradayBars = await readIntradayBars(targetDate, item.code);
          if (!intradayBars) return null;
          return extractStockMetrics({
            code: item.code,
            name: item.name,
            rawBars: item.rawBars,
            thsItem: item.thsItem,
            intradayBars,
            fallbackAmount: item.fallbackAmount,
          });
        }),
      );
      for (const m of enriched) {
        if (m) metricsByCode.set(m.code, m);
      }
    }

    const getStockUnionReport = (rawCode, opts = {}) => {
      const code = normalizeCode(rawCode);
      const pool = index.getStockUnionPool(code);
      const scored = scorePoolBullBear(pool.codes, metricsByCode, pool.codeToMatchedGroups, opts);
      const focusMetrics = metricsByCode.get(code) || null;
      return {
        mode: "stock-union",
        date: targetDate,
        focus: {
          code,
          name: focusMetrics?.name || nameMap.get(code) || code,
          pct: focusMetrics?.pct ?? null,
          close: focusMetrics?.close ?? null,
          isLimitUp: focusMetrics?.isLimitUp ?? false,
          isLimitDown: focusMetrics?.isLimitDown ?? false,
          isBrokenBoard: focusMetrics?.isBrokenBoard ?? false,
        },
        groups: pool.groups,
        poolSize: scored.poolSize,
        limitUpCount: scored.limitUpCount,
        limitDownCount: scored.limitDownCount,
        brokenBoardCount: scored.brokenBoardCount,
        bullCount: scored.bullCount,
        coreBullCount: scored.coreBullCount,
        bearCount: scored.bearCount,
        coreBearCount: scored.coreBearCount,
        bulls: scored.bulls.map(summarizeBriefItem),
        bears: scored.bears.map(summarizeBriefItem),
      };
    };

    const getGroupReport = (groupKey, opts = {}) => {
      const pool = index.getSingleGroupPool(groupKey);
      if (!pool) return null;
      const scored = scorePoolBullBear(pool.codes, metricsByCode, pool.codeToMatchedGroups, opts);
      return {
        mode: "group",
        date: targetDate,
        group: pool.group,
        groups: pool.groups,
        poolSize: scored.poolSize,
        limitUpCount: scored.limitUpCount,
        limitDownCount: scored.limitDownCount,
        brokenBoardCount: scored.brokenBoardCount,
        bullCount: scored.bullCount,
        coreBullCount: scored.coreBullCount,
        bearCount: scored.bearCount,
        coreBearCount: scored.coreBearCount,
        bulls: scored.bulls.map(summarizeBriefItem),
        bears: scored.bears.map(summarizeBriefItem),
      };
    };

    let cachedOverview = null;
    const getActiveOverview = () => {
      if (cachedOverview) return cachedOverview;

      // 全市场总榜
      const allCodes = [...metricsByCode.keys()];
      const codeGroupsForAll = new Map();
      for (const code of allCodes) {
        const gs = index.getGroupsForCode(code);
        if (gs.length) codeGroupsForAll.set(code, gs);
      }
      const marketScored = scorePoolBullBear(allCodes, metricsByCode, codeGroupsForAll, {
        minScore: 60,
        maxItems: 15,
      });

      const activeGroups = [];
      for (const [groupKey, members] of index.groupToCodes.entries()) {
        const meta = index.groupMeta.get(groupKey);
        if (!meta) continue;
        const memberList = [...members];
        const grpMap = new Map();
        for (const c of memberList) grpMap.set(c, [meta]);
        const scored = scorePoolBullBear(memberList, metricsByCode, grpMap, {
          minScore: 58,
          maxItems: 3,
        });
        const hasCoreSignal =
          scored.coreBullCount > 0 ||
          scored.coreBearCount > 0 ||
          scored.bullCount > 0 ||
          scored.bearCount > 0;
        if (!hasCoreSignal) continue;
        activeGroups.push({
          key: meta.key,
          type: meta.type,
          label: meta.label,
          poolSize: scored.poolSize,
          limitUpCount: scored.limitUpCount,
          limitDownCount: scored.limitDownCount,
          brokenBoardCount: scored.brokenBoardCount,
          bullCount: scored.bullCount,
          coreBullCount: scored.coreBullCount,
          bearCount: scored.bearCount,
          coreBearCount: scored.coreBearCount,
          topBullScore: scored.bulls[0]?.totalScore || 0,
          topBearScore: scored.bears[0]?.totalScore || 0,
          topBulls: scored.bulls.map(summarizeBriefItem),
          topBears: scored.bears.map(summarizeBriefItem),
        });
      }

      activeGroups.sort(
        (a, b) =>
          Math.max(b.topBearScore, b.topBullScore) - Math.max(a.topBearScore, a.topBullScore) ||
          b.limitUpCount + b.limitDownCount - (a.limitUpCount + a.limitDownCount),
      );

      const stockSearchList = allCodes
        .map((c) => {
          const m = metricsByCode.get(c);
          return {
            code: c,
            name: m?.name || c,
            pct: m?.pct ?? 0,
            groupCount: index.getGroupsForCode(c).length,
          };
        })
        .sort((a, b) => a.code.localeCompare(b.code));

      cachedOverview = {
        mode: "overview",
        version: BULL_BEAR_VERSION,
        date: targetDate,
        summary: {
          marketStockCount: metricsByCode.size,
          limitUpCount: marketScored.limitUpCount,
          limitDownCount: marketScored.limitDownCount,
          brokenBoardCount: marketScored.brokenBoardCount,
          activeGroupCount: activeGroups.length,
          activeTopicCount: activeGroups.filter((g) => g.type === "topic").length,
          activeSectorCount: activeGroups.filter((g) => g.type === "sector").length,
          coreBullCount: marketScored.coreBullCount,
          coreBearCount: marketScored.coreBearCount,
        },
        topBulls: marketScored.bulls.map(summarizeBriefItem),
        topBears: marketScored.bears.map(summarizeBriefItem),
        activeGroups,
        stockSearchList,
      };
      return cachedOverview;
    };

    return {
      version: BULL_BEAR_VERSION,
      date: targetDate,
      memoKey,
      index,
      metricsByCode,
      getStockUnionReport,
      getGroupReport,
      getActiveOverview,
    };
  });

  touchMemo(contextMemo, memoKey, context, CONTEXT_LRU_LIMIT);
  return context;
}
