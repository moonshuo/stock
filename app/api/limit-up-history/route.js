import { readdir } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { loadDailyMarket, runDailyMarketTask } from "../daily-market/route.js";

export const dynamic = "force-dynamic";

const FIVE_MIN_DIR = path.join(process.cwd(), "5分钟数据");
const REMOTE_MEMO_TTL_MS = 15 * 60 * 1000;
const REMOTE_MEMO_LIMIT = 6000;
const remoteStockMemo = new Map();

function toSecid(code) {
  const value = String(code || "").replace(/\D/g, "").padStart(6, "0").slice(-6);
  if (value.startsWith("6")) return `1.${value}`;
  return `0.${value}`;
}

function limitThreshold(code) {
  const value = String(code || "");
  if (value.startsWith("8") || value.startsWith("4")) return 29.5;
  if (value.startsWith("300") || value.startsWith("688")) return 19.5;
  return 9.5;
}

function touchRemoteMemo(key, record, now) {
  if (remoteStockMemo.has(key)) remoteStockMemo.delete(key);
  remoteStockMemo.set(key, { record, fetchedAt: now });
  while (remoteStockMemo.size > REMOTE_MEMO_LIMIT) {
    remoteStockMemo.delete(remoteStockMemo.keys().next().value);
  }
}

async function listLocalDatesInRange(begCompact, endCompact) {
  const dates = [];
  let years;
  try {
    years = await readdir(FIVE_MIN_DIR, { withFileTypes: true });
  } catch {
    return dates;
  }
  for (const entry of years) {
    if (!entry.isDirectory() || !/^\d{4}$/.test(entry.name)) continue;
    const files = await readdir(path.join(FIVE_MIN_DIR, entry.name)).catch(() => []);
    for (const file of files) {
      const m = /^(\d{8})\.parquet$/.exec(file);
      if (m && m[1] >= begCompact && m[1] <= endCompact) {
        dates.push(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`);
      }
    }
  }
  return dates.sort();
}

async function scanFromLocalParquet(codes, begCompact, endCompact) {
  const localDates = await listLocalDatesInRange(begCompact, endCompact);
  if (localDates.length < 20) return null;
  const codeSet = new Set(codes);
  const stats = new Map();
  await runDailyMarketTask(async () => {
    for (const date of localDates) {
      const payload = await loadDailyMarket(date, { localOnly: true, strictTradingDay: true });
      if (payload?.error || !Array.isArray(payload?.limitUpStocks)) continue;
      for (const stock of payload.limitUpStocks) {
        const code = String(stock.code || "");
        if (!codeSet.has(code)) continue;
        const pct = Number(stock.changePct);
        if (!Number.isFinite(pct) || pct < limitThreshold(code)) continue;
        const cur = stats.get(code);
        if (!cur) stats.set(code, { count: 1, lastDate: payload.date });
        else { cur.count += 1; cur.lastDate = payload.date; }
      }
    }
  });
  return { records: Object.fromEntries(stats.entries()), localDays: localDates.length };
}

async function scanStock(code, beg, end) {
  const key = `${code}|${beg}|${end}`;
  const cached = remoteStockMemo.get(key);
  if (cached && Date.now() - cached.fetchedAt < REMOTE_MEMO_TTL_MS) return cached.record;
  const url = new URL("https://push2his.eastmoney.com/api/qt/stock/kline/get");
  url.searchParams.set("secid", toSecid(code));
  url.searchParams.set("klt", "101");
  url.searchParams.set("fqt", "1");
  url.searchParams.set("beg", beg);
  url.searchParams.set("end", end);
  url.searchParams.set("lmt", "45");
  url.searchParams.set("fields1", "f1,f2,f3,f4,f5,f6");
  url.searchParams.set("fields2", "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61");
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
    headers: { Referer: "https://quote.eastmoney.com/", "User-Agent": "Mozilla/5.0" },
  });
  if (!response.ok) throw new Error(`${code} 日线请求失败`);
  const payload = await response.json();
  const limitUps = (payload?.data?.klines || []).map((row) => row.split(",")).filter((row) => Number(row[8]) >= limitThreshold(code));
  const record = limitUps.length ? { count: limitUps.length, lastDate: limitUps.at(-1)[0] } : null;
  touchRemoteMemo(key, record, Date.now());
  return record;
}

export async function GET(request) {
  const codes = [...new Set((new URL(request.url).searchParams.get("codes") || "").split(",").map((code) => code.trim()).filter((code) => /^\d{6}$/.test(code)))].slice(0, 120);
  if (!codes.length) return NextResponse.json({ records: {} });
  const endDate = new Date();
  const beginDate = new Date(endDate);
  beginDate.setDate(beginDate.getDate() - 45);
  const formatDate = (date) => `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  const beg = formatDate(beginDate);
  const end = formatDate(endDate);

  const localResult = await scanFromLocalParquet(codes, beg, end).catch(() => null);
  if (localResult) {
    return NextResponse.json({
      records: localResult.records,
      scanned: codes.length,
      period: "近 30 个交易日",
      source: "local-parquet",
      localDays: localResult.localDays,
    });
  }

  const records = {};
  for (let start = 0; start < codes.length; start += 6) {
    const batch = codes.slice(start, start + 6);
    const results = await Promise.all(batch.map(async (code) => ({ code, record: await scanStock(code, beg, end).catch(() => null) })));
    for (const { code, record } of results) if (record) records[code] = record;
  }
  return NextResponse.json({ records, scanned: codes.length, period: "近 30 个交易日", source: "eastmoney" });
}
