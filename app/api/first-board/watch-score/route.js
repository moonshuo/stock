import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server.js";
import { loadDailyMarket, runDailyMarketTask } from "../../daily-market/route.js";
import { topicCalendar } from "../../../../lib/topic-calendar.js";
import { readJsonMemo, statSignature } from "../../../../lib/json-store.js";
import { normalizeCode } from "../../../lib/sectorSystem.js";
import {
  WATCH_SCORE_VERSION,
  isMainBoardCode,
  normalizeDailyBars,
  scoreWatchCandidate,
} from "../../../../lib/first-board-watch-score.js";
import { loadMarketBullBearContext } from "../../../../lib/sector-bull-bear-service.js";
import { BULL_BEAR_VERSION } from "../../../../lib/sector-bull-bear.js";
import { CONCEPT_REGISTRY_PATH } from "../../../../lib/concept-registry.js";
import { getPointInTimeTopicsSignature, loadPointInTimeTopics } from "../../../../lib/ai-auto-classify-service.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const require = createRequire(path.join(process.cwd(), "package.json"));
const duckdb = require("duckdb");

const ROOT = process.cwd();
const FIVE_MIN_DIR = path.join(ROOT, "5分钟数据");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "动态观察仓"]);

const CIRC_SHARES_TTL_MS = 6 * 60 * 60 * 1000;
const circSharesMemo = new Map();
const WATCH_RESPONSE_LIMIT = 16;
const watchResponseMemo = new Map();

function touchResponseMemo(key, entry) {
  if (watchResponseMemo.has(key)) watchResponseMemo.delete(key);
  watchResponseMemo.set(key, entry);
  while (watchResponseMemo.size > WATCH_RESPONSE_LIMIT) {
    watchResponseMemo.delete(watchResponseMemo.keys().next().value);
  }
}

async function listParquetFilesUpTo(targetDate, limit = 65) {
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

function toTencentSymbol(code) {
  const norm = normalizeCode(code);
  return `${norm.startsWith("6") ? "sh" : "sz"}${norm}`;
}

async function fetchCircSharesFromTencent(codes) {
  const result = new Map();
  const chunks = [];
  for (let i = 0; i < codes.length; i += 100) chunks.push(codes.slice(i, i + 100));
  for (const chunk of chunks) {
    const symbols = chunk.map(toTencentSymbol).join(",");
    const res = await fetch(`https://qt.gtimg.cn/q=${symbols}`, {
      cache: "no-store",
      headers: { Referer: "https://gu.qq.com/", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) continue;
    const text = new TextDecoder("gb18030").decode(await res.arrayBuffer());
    for (const line of text.split(/;\s*/)) {
      const m = /^v_[a-z]{2}(\d{6})="([\s\S]*)"$/.exec(line.trim());
      if (!m) continue;
      const code = normalizeCode(m[1]);
      const fields = m[2].split("~");
      const price = Number(fields[3]);
      const circMvYi = Number(fields[44]);
      if (Number.isFinite(price) && price > 0 && Number.isFinite(circMvYi) && circMvYi > 0) {
        result.set(code, (circMvYi * 1e8) / price);
      }
    }
  }
  return result;
}

async function getCircSharesMap(codes) {
  const now = Date.now();
  const out = new Map();
  const missing = [];
  for (const raw of codes) {
    const code = normalizeCode(raw);
    const cached = circSharesMemo.get(code);
    if (cached && now - cached.fetchedAt < CIRC_SHARES_TTL_MS) {
      out.set(code, cached.shares);
    } else {
      missing.push(code);
    }
  }
  if (missing.length) {
    const fetched = await fetchCircSharesFromTencent(missing).catch(() => new Map());
    const stamp = Date.now();
    for (const code of missing) {
      const shares = fetched.get(code) ?? null;
      if (shares !== null) {
        circSharesMemo.set(code, { shares, fetchedAt: stamp });
        out.set(code, shares);
      }
    }
  }
  return out;
}

async function queryBarsViaDuckDb(filePaths, codes) {
  if (!filePaths.length || !codes.length) return new Map();
  const db = new duckdb.Database(":memory:");
  try {
    const filePlaceholders = filePaths.map(() => "?").join(",");
    const codePlaceholders = codes.map(() => "?").join(",");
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
        where left(code, 6) in (${codePlaceholders})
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
      db.all(sql, ...filePaths, ...codes, (err, res) => (err ? reject(err) : resolve(res)));
    });
    const byCode = new Map();
    for (const row of rows) {
      const code = normalizeCode(row.code);
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(row);
    }
    return byCode;
  } finally {
    db.close();
  }
}

function buildGroupLookups(topicsData, sectorMapData) {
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
    const clsList = stock.classifications || [];
    const firstCls = clsList[0] || {};
    const parts = [
      stock.primary_sector || firstCls.primary_sector || "",
      firstCls.secondary_sector || "",
    ].filter(Boolean);
    if (parts.length) codeToPrimaryHint.set(code, parts.join(" / "));
  }

  return { codeToTopics, codeToPrimaryHint };
}

function findPrevTradingDay(targetDate, calendarDays, parquetDates) {
  if (Array.isArray(calendarDays) && calendarDays.length) {
    const sorted = [...calendarDays].sort();
    const idx = sorted.indexOf(targetDate);
    if (idx > 0) return sorted[idx - 1];
    const older = sorted.filter((d) => d < targetDate);
    if (older.length) return older[older.length - 1];
  }
  const olderFiles = (parquetDates || []).filter((d) => d < targetDate);
  return olderFiles.length ? olderFiles[olderFiles.length - 1] : null;
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = (searchParams.get("date") || "").trim();
    const ifNoneMatch = request?.headers?.get("if-none-match");

    const cal = await topicCalendar().catch(() => ({ days: [] }));
    const parquetList = await listParquetFilesUpTo(dateParam || "9999-12-31", 65);
    if (!parquetList.length) {
      return NextResponse.json({ error: "本地暂无可用行情 Parquet 文件" }, { status: 404 });
    }
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : parquetList.at(-1).date;
    const latestFile = parquetList.at(-1);
    const [latestSig, topicsSig, sectorSig, conceptSig] = await Promise.all([
      statSignature(latestFile.path),
      getPointInTimeTopicsSignature(),
      statSignature(STOCK_SECTOR_MAP_PATH),
      statSignature(CONCEPT_REGISTRY_PATH),
    ]);
    const memoKey = `${WATCH_SCORE_VERSION}|bb:${BULL_BEAR_VERSION}|${targetDate}|${parquetList.length}|${latestSig}|${topicsSig}|${sectorSig}|${conceptSig}`;
    const cached = watchResponseMemo.get(memoKey);
    if (cached) {
      touchResponseMemo(memoKey, cached);
      const headers = { ETag: cached.etag, "Cache-Control": "no-cache" };
      if (ifNoneMatch && ifNoneMatch === cached.etag) return new NextResponse(null, { status: 304, headers });
      return new NextResponse(cached.body, { status: 200, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
    }

    const outcome = await runDailyMarketTask(async () => {
      const todayData = await loadDailyMarket(targetDate, { localOnly: true });
      if (todayData?.error) return { status: todayData.status || 400, error: todayData.error };

      const parquetDates = parquetList.map((item) => item.date);
      const prevDate = findPrevTradingDay(todayData.date, cal.days, parquetDates);
      const [prevData, pitTopicsRes, sectorMapData] = await Promise.all([
        prevDate ? loadDailyMarket(prevDate, { localOnly: true }) : Promise.resolve(null),
        loadPointInTimeTopics(todayData.date),
        readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] }),
      ]);
      const topicsData = pitTopicsRes.topicsData;

      const prevLimitSet = new Set(
        (!prevData?.error && Array.isArray(prevData?.limitUpStocks))
          ? prevData.limitUpStocks.map((s) => normalizeCode(s.code))
          : [],
      );
      const allLimitUps = todayData.limitUpStocks || [];
      const { codeToTopics, codeToPrimaryHint } = buildGroupLookups(topicsData, sectorMapData);

      const firstBoards = allLimitUps.filter((s) => !prevLimitSet.has(normalizeCode(s.code)));
      const mainFirstBoards = [];
      const filteredOut = [];
      for (const s of firstBoards) {
        const code = normalizeCode(s.code);
        const name = String(s.name || "").trim() || code;
        if (!isMainBoardCode(code)) {
          filteredOut.push({ code, name, filterReason: "非主板股票" });
        } else {
          mainFirstBoards.push(s);
        }
      }

      const mainCodes = mainFirstBoards.map((s) => normalizeCode(s.code));
      const [barsByCode, circSharesMap, bullBearCtx] = await Promise.all([
        queryBarsViaDuckDb(parquetList.map((item) => item.path), mainCodes),
        getCircSharesMap(mainCodes),
        loadMarketBullBearContext(todayData.date),
      ]);

      const gradeA = [];
      const gradeB = [];
      const belowThreshold = [];

      for (const s of mainFirstBoards) {
        const code = normalizeCode(s.code);
        const name = String(s.name || "").trim() || code;
        const shares = circSharesMap.get(code) ?? null;
        const rawBars = barsByCode.get(code) || [];
        const bars = normalizeDailyBars(rawBars, shares);
        const todayBar = bars.at(-1);
        const circMvYi = shares && todayBar?.close ? (shares * todayBar.close) / 1e8 : null;

        // 统一使用「产业二级板块 + 自定义题材并集池」计算板块分与多空标杆
        const union = bullBearCtx.getStockUnionReport(code, { minScore: 50, maxItems: 5 });
        const maxGroupLimitUps = Math.max(1, union.limitUpCount || 1);
        let bestLabel = "独立首板";
        if (union.groups.length > 0 && maxGroupLimitUps > 1) {
          if (union.groups.length === 1) {
            const g = union.groups[0];
            bestLabel = `${g.type === "topic" ? "题材" : "产业"}「${g.label}」${maxGroupLimitUps}涨停`;
          } else {
            bestLabel = `并集(${union.groups.length}类) ${maxGroupLimitUps}涨停`;
          }
        }

        const topicTitles = [...(codeToTopics.get(code) || [])];
        const scored = scoreWatchCandidate({
          code,
          name,
          bars,
          circMvYi,
          sectorAssist: { maxGroupLimitUps, label: bestLabel },
        });

        const sectorPool = {
          groups: union.groups,
          poolSize: union.poolSize,
          limitUpCount: union.limitUpCount,
          bullCount: union.bullCount,
          coreBullCount: union.coreBullCount,
          bearCount: union.bearCount,
          coreBearCount: union.coreBearCount,
          topBulls: union.bulls.slice(0, 3).map((b) => ({
            code: b.code,
            name: b.name,
            score: b.totalScore,
            tier: b.tier,
            pct: b.metrics.pct,
            sealTime: b.metrics.sealTimeStr,
            tags: b.tags.slice(0, 2),
          })),
          topBears: union.bears.slice(0, 3).map((b) => ({
            code: b.code,
            name: b.name,
            score: b.totalScore,
            tier: b.tier,
            pct: b.metrics.pct,
            drawdown: b.metrics.drawdownFromHigh,
            tags: b.tags.slice(0, 2),
          })),
        };

        const enrich = {
          ...scored,
          topics: topicTitles,
          sectorHint: codeToPrimaryHint.get(code) || "",
          amountYi: Number((Number(s.amount || 0) / 1e8).toFixed(2)),
          sectorPool,
        };

        if (!scored.eligible) {
          filteredOut.push({ code, name, filterReason: scored.filterReason, circMvYi: circMvYi ? Number(circMvYi.toFixed(1)) : null });
        } else if (scored.grade === "A") {
          gradeA.push(enrich);
        } else if (scored.grade === "B") {
          gradeB.push(enrich);
        } else {
          belowThreshold.push(enrich);
        }
      }

      const sortDesc = (a, b) => b.totalScore - a.totalScore || (b.dimensions?.pattern?.score || 0) - (a.dimensions?.pattern?.score || 0);
      gradeA.sort(sortDesc);
      gradeB.sort(sortDesc);
      belowThreshold.sort(sortDesc);

      const payload = {
        version: WATCH_SCORE_VERSION,
        date: todayData.date,
        prevDate: prevDate || null,
        windowDays: parquetList.length,
        rules: {
          board: "仅主板（10cm）",
          circMvRangeYi: [25, 300],
          highPositionFilter: "未启用",
          sectorScope: "全部产业二级板块 + 全部自定义题材并集去重",
          weights: { position: 25, volume: 25, pattern: 25, quality: 15, sector: 10 },
          thresholds: { A: 80, B: 65 },
        },
        summary: {
          totalLimitUpCount: allLimitUps.length,
          firstBoardCount: firstBoards.length,
          mainBoardFirstBoardCount: mainFirstBoards.length,
          eligibleCount: gradeA.length + gradeB.length + belowThreshold.length,
          gradeACount: gradeA.length,
          gradeBCount: gradeB.length,
          belowThresholdCount: belowThreshold.length,
          filteredOutCount: filteredOut.length,
        },
        gradeA,
        gradeB,
        belowThreshold,
        filteredOut,
      };
      const body = JSON.stringify(payload);
      const etag = `"${createHash("sha1").update(memoKey).digest("hex").slice(0, 16)}"`;
      return { status: 200, body, etag };
    });

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    touchResponseMemo(memoKey, { etag: outcome.etag, body: outcome.body });
    const headers = { ETag: outcome.etag, "Cache-Control": "no-cache" };
    if (ifNoneMatch && ifNoneMatch === outcome.etag) return new NextResponse(null, { status: 304, headers });
    return new NextResponse(outcome.body, { status: 200, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  } catch (error) {
    return NextResponse.json({ error: `观察评分计算失败：${error.message}` }, { status: 500 });
  }
}
