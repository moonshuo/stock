import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const QUOTE_TTL_MS = 15 * 1000;
const QUOTE_CACHE_LIMIT = 10_000;
const EASTMONEY_CHUNK_SIZE = 200;
const TENCENT_CHUNK_SIZE = 150;
const MAX_CONCURRENCY = 4;
const quoteMemo = new Map();

function normalizeCode(code) {
  const digits = String(code || "").replace(/\D/g, "");
  return digits ? digits.padStart(6, "0").slice(-6) : "";
}

function toSecid(code) {
  const value = normalizeCode(code);
  if (!value) return "";
  if (value.startsWith("8") || value.startsWith("4") || value.startsWith("920")) return `0.${value}`;
  if (value.startsWith("6")) return `1.${value}`;
  return `0.${value}`;
}

function cleanNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number !== -100 ? number : null;
}

function toTencentSymbol(code) {
  const value = normalizeCode(code);
  if (!value) return "";
  return `${value.startsWith("6") ? "sh" : "sz"}${value}`;
}

function touchQuoteMemo(code, quote, now) {
  if (quoteMemo.has(code)) quoteMemo.delete(code);
  quoteMemo.set(code, { quote, fetchedAt: now });
  while (quoteMemo.size > QUOTE_CACHE_LIMIT) {
    quoteMemo.delete(quoteMemo.keys().next().value);
  }
}

function chunkList(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const results = new Array(items.length);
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

async function fetchEastmoneyBatch(secids) {
  const url = new URL("https://push2.eastmoney.com/api/qt/ulist.np/get");
  url.searchParams.set("fltt", "2");
  url.searchParams.set("fields", "f12,f14,f2,f3,f4,f5,f6,f124");
  url.searchParams.set("secids", secids.join(","));
  const response = await fetch(url, {
    cache: "no-store",
    headers: {
      Referer: "https://quote.eastmoney.com/",
      "User-Agent": "Mozilla/5.0",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`东方财富行情请求失败：HTTP ${response.status}`);
  const payload = await response.json();
  const quotes = {};
  for (const item of payload?.data?.diff || []) {
    const code = String(item.f12 || "");
    if (!code) continue;
    quotes[code] = {
      code,
      name: item.f14 || "",
      price: cleanNumber(item.f2),
      changePct: cleanNumber(item.f3),
      change: cleanNumber(item.f4),
      volume: cleanNumber(item.f5),
      amount: cleanNumber(item.f6),
      tradeTime: Number.isFinite(Number(item.f124)) && Number(item.f124) > 0
        ? new Date(Number(item.f124) * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
        : "",
    };
  }
  return quotes;
}

async function fetchEastmoneyQuotes(codes) {
  const secids = Array.from(new Set(codes.map(toSecid).filter(Boolean)));
  const chunks = chunkList(secids, EASTMONEY_CHUNK_SIZE);
  const batches = await runWithConcurrency(chunks, MAX_CONCURRENCY, fetchEastmoneyBatch);
  const quotes = Object.assign({}, ...batches);
  if (!Object.keys(quotes).length) throw new Error("东方财富行情返回为空");
  return quotes;
}

async function fetchTencentBatch(symbols) {
  const response = await fetch(`https://qt.gtimg.cn/q=${symbols.join(",")}`, {
    cache: "no-store",
    headers: { Referer: "https://gu.qq.com/", "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`腾讯行情请求失败：HTTP ${response.status}`);
  // 腾讯行情为 GB18030 编码；直接按 UTF-8 读取会导致备用源的股票名称乱码。
  const text = new TextDecoder("gb18030").decode(await response.arrayBuffer());
  const quotes = {};
  for (const line of text.split(/;\s*/)) {
    const match = /^v_([a-z]{2})(\d{6})="([\s\S]*)"$/.exec(line.trim());
    if (!match) continue;
    const [, , code, payload] = match;
    const fields = payload.split("~");
    const price = cleanNumber(fields[3]);
    const preClose = cleanNumber(fields[4]);
    if (!Number.isFinite(price) || !Number.isFinite(preClose) || preClose === 0) continue;
    quotes[code] = {
      code,
      name: fields[1] || "",
      price,
      changePct: cleanNumber(fields[32]),
      change: cleanNumber(fields[31]),
      volume: cleanNumber(fields[6]),
      amount: cleanNumber(fields[37]),
      tradeTime: /^\d{14}$/.test(fields[30] || "")
        ? `${fields[30].slice(0, 4)}-${fields[30].slice(4, 6)}-${fields[30].slice(6, 8)} ${fields[30].slice(8, 10)}:${fields[30].slice(10, 12)}:${fields[30].slice(12, 14)}`
        : "",
    };
  }
  return quotes;
}

async function fetchTencentQuotes(codes) {
  const symbols = Array.from(new Set(codes.map(toTencentSymbol).filter(Boolean)));
  const chunks = chunkList(symbols, TENCENT_CHUNK_SIZE);
  const batches = await runWithConcurrency(chunks, MAX_CONCURRENCY, fetchTencentBatch);
  const quotes = Object.assign({}, ...batches);
  if (!Object.keys(quotes).length) throw new Error("腾讯行情返回为空");
  return quotes;
}

function responseMeta(quotes = {}) {
  const quoteTime = Object.values(quotes).map((quote) => quote.tradeTime).filter(Boolean).sort().at(-1) || "";
  const fetchedAt = new Date().toISOString();
  return { quoteTime, fetchedAt, updatedAt: quoteTime || new Date().toLocaleTimeString("zh-CN", { hour12: false }) };
}

async function loadQuotesForCodes(rawCodes) {
  const normalized = Array.from(new Set((rawCodes || []).map(normalizeCode).filter(Boolean)));
  if (!normalized.length) {
    return NextResponse.json({ quotes: {}, ...responseMeta() });
  }

  const now = Date.now();
  const quotes = {};
  const missing = [];
  for (const code of normalized) {
    const cached = quoteMemo.get(code);
    if (cached && now - cached.fetchedAt < QUOTE_TTL_MS) {
      quotes[code] = cached.quote;
    } else {
      missing.push(code);
    }
  }

  if (!missing.length) {
    return NextResponse.json({ quotes, source: "memory-cache", ...responseMeta(quotes) });
  }

  try {
    const fresh = await fetchEastmoneyQuotes(missing);
    const stamp = Date.now();
    for (const [code, quote] of Object.entries(fresh)) {
      quotes[code] = quote;
      touchQuoteMemo(code, quote, stamp);
    }
    return NextResponse.json({ quotes, source: "eastmoney", ...responseMeta(quotes) });
  } catch (eastmoneyError) {
    try {
      const fresh = await fetchTencentQuotes(missing);
      const stamp = Date.now();
      for (const [code, quote] of Object.entries(fresh)) {
        quotes[code] = quote;
        touchQuoteMemo(code, quote, stamp);
      }
      return NextResponse.json({ quotes, source: "tencent", ...responseMeta(quotes) });
    } catch (tencentError) {
      if (Object.keys(quotes).length) {
        return NextResponse.json({ quotes, source: "memory-cache-partial", ...responseMeta(quotes) });
      }
      return NextResponse.json(
        { quotes: {}, error: "行情获取失败", detail: { eastmoney: eastmoneyError.message, tencent: tencentError.message }, ...responseMeta() },
        { status: 502 },
      );
    }
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const codes = (searchParams.get("codes") || "")
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);
  return loadQuotesForCodes(codes);
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ quotes: {}, error: "请求体必须是合法 JSON" }, { status: 400 });
  }
  const codes = Array.isArray(body?.codes)
    ? body.codes.map((code) => String(code || "").trim()).filter(Boolean)
    : [];
  return loadQuotesForCodes(codes);
}
