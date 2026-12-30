import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { isThirdBoardStockCode } from "../../lib/sectorSystem";
import { invalidateJsonMemo, readJsonMemo } from "../../../lib/json-store.js";

export const dynamic = "force-dynamic";

const EASTMONEY_UNIVERSE_URL = "https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=6000&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m%3A0%2Bt%3A6%2Cm%3A1%2Bt%3A2%2Cm%3A1%2Bt%3A23&fields=f12%2Cf14";
const STOCK_NAME_MAP_PATH = path.join(process.cwd(), "data", "stock_name_map.json");
const UNIVERSE_TTL_MS = 6 * 60 * 60 * 1000;
const FALLBACK_TTL_MS = 5 * 60 * 1000;

let universeMemo = null;
let universeInFlight = null;

async function persistStockNames(stocks) {
  let previous = { version: "1.0", names: {} };
  try {
    previous = await readJsonMemo(STOCK_NAME_MAP_PATH, { version: "1.0", names: {} });
  } catch {}
  const names = { ...(previous.names || {}) };
  let changed = false;
  for (const stock of stocks) {
    if (names[stock.code] !== stock.name) {
      names[stock.code] = stock.name;
      changed = true;
    }
  }
  if (!changed) return Object.keys(names).length;
  await mkdir(path.dirname(STOCK_NAME_MAP_PATH), { recursive: true });
  const tempPath = `${STOCK_NAME_MAP_PATH}.tmp`;
  await writeFile(tempPath, `${JSON.stringify({ version: "1.1", updated_at: new Date().toISOString(), names }, null, 2)}\n`, "utf8");
  await rename(tempPath, STOCK_NAME_MAP_PATH);
  invalidateJsonMemo(STOCK_NAME_MAP_PATH);
  return Object.keys(names).length;
}

async function readLocalStockNames() {
  try {
    const payload = await readJsonMemo(STOCK_NAME_MAP_PATH, { names: {} });
    return Object.entries(payload?.names || {})
      .map(([code, name]) => ({ code: String(code), name: String(name || "").trim() }))
      .filter((stock) => /^\d{6}$/.test(stock.code) && stock.name && !isThirdBoardStockCode(stock.code));
  } catch {
    return [];
  }
}

async function fetchUniverseSnapshot() {
  try {
    const response = await fetch(EASTMONEY_UNIVERSE_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
      headers: {
        Referer: "https://quote.eastmoney.com/",
        "User-Agent": "Mozilla/5.0",
      },
    });
    if (!response.ok) throw new Error(`股票库请求失败：${response.status}`);
    const payload = await response.json();
    const stocks = (payload?.data?.diff || []).map((item) => ({
      code: String(item.f12 || ""),
      name: String(item.f14 || "").trim(),
    })).filter((stock) => stock.code && stock.name && !isThirdBoardStockCode(stock.code));
    if (!stocks.length) throw new Error("全市场股票池返回为空");
    const localNameCount = await persistStockNames(stocks);
    const data = { stocks, source: "eastmoney", localNameCount, updatedAt: new Date().toISOString() };
    const body = JSON.stringify(data);
    const etag = `"${createHash("sha1").update(`eastmoney|${stocks.length}|${localNameCount}`).digest("hex").slice(0, 16)}"`;
    return { status: 200, body, etag, ttl: UNIVERSE_TTL_MS };
  } catch (error) {
    const stocks = await readLocalStockNames();
    if (stocks.length) {
      const data = { stocks, source: "local-name-cache", fallbackReason: error.message, updatedAt: new Date().toISOString() };
      const body = JSON.stringify(data);
      const etag = `"${createHash("sha1").update(`local|${stocks.length}`).digest("hex").slice(0, 16)}"`;
      return { status: 200, body, etag, ttl: FALLBACK_TTL_MS };
    }
    return { status: 502, body: JSON.stringify({ stocks: [], error: error.message }), etag: null, ttl: 0 };
  }
}

export async function GET(request) {
  const ifNoneMatch = request?.headers?.get("if-none-match");
  if (universeMemo && Date.now() - universeMemo.fetchedAt < universeMemo.ttl) {
    const headers = { ETag: universeMemo.etag, "Cache-Control": "no-cache" };
    if (ifNoneMatch && ifNoneMatch === universeMemo.etag) return new NextResponse(null, { status: 304, headers });
    return new NextResponse(universeMemo.body, { status: 200, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  }
  if (!universeInFlight) {
    universeInFlight = fetchUniverseSnapshot().finally(() => { universeInFlight = null; });
  }
  const result = await universeInFlight;
  if (result.status !== 200) {
    return new NextResponse(result.body, { status: result.status, headers: { "Content-Type": "application/json; charset=utf-8" } });
  }
  universeMemo = { etag: result.etag, body: result.body, ttl: result.ttl, fetchedAt: Date.now() };
  const headers = { ETag: result.etag, "Cache-Control": "no-cache" };
  if (ifNoneMatch && ifNoneMatch === result.etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(result.body, { status: 200, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
}
