import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const quoteDir = path.join(process.cwd(), "data", "topic_quotes");

export async function readJSON(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export async function saveJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

const symbol = (code) => (/^(4|8|92)/.test(code) ? "bj" : code.startsWith("6") ? "sh" : "sz") + code;
const positive = (v) => (Number.isFinite(+v) && +v > 0 ? +v : null);

export function parseQuotes(text, date, codes) {
  const quotes = {};
  const requested = new Set(codes.map(symbol));
  for (const [, key, line] of text.matchAll(/v_([a-z]{2}\d{6})="([^"]*)"/g)) {
    const f = line.split("~");
    const stamp = f[30] || "";
    if (
      !requested.has(key) ||
      key.slice(2) !== f[2] ||
      !/^\d{14}$/.test(stamp) ||
      stamp.slice(0, 8) !== date.replaceAll("-", "") ||
      stamp.slice(8, 12) < "0930"
    )
      continue;
    const [close, pre, open, high, low] = [3, 4, 5, 33, 34].map((i) => positive(f[i]));
    if (!close || !pre || !open || !(high >= Math.max(open, close)) || !low || low > Math.min(open, close))
      continue;
    const time = stamp.slice(8, 10) + ":" + stamp.slice(10, 12) + ":" + stamp.slice(12);
    const amount = positive(f[35]?.split("/")[2]) || positive(+f[37] * 10000);
    quotes[f[2]] = {
      date,
      code: f[2],
      time,
      open,
      high,
      low,
      close,
      pre,
      amount,
      pct: (close / pre - 1) * 100,
      confirmed: time >= "15:00",
      source: "tencent",
    };
  }
  return quotes;
}

async function get(url, referer) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { "User-Agent": "Mozilla/5.0", Referer: referer },
  });
  if (!response.ok) throw Error("行情源 HTTP " + response.status);
  return response;
}

export async function liveQuotes(date, codes) {
  const result = {};
  for (let i = 0; i < codes.length; i += 60) {
    const batch = codes.slice(i, i + 60);
    const r = await get("https://qt.gtimg.cn/q=" + batch.map(symbol).join(","), "https://gu.qq.com/");
    Object.assign(result, parseQuotes(new TextDecoder("gb18030").decode(await r.arrayBuffer()), date, batch));
  }
  return result;
}

// The opening point is separate from the 09:31 continuous-trading bar.
// Use reported turnover only, checking that it is a single-price match.
export function openingAmount(price, high, low, shares, amount) {
  if (!positive(price) || !positive(shares) || !positive(amount) || +high !== +price || +low !== +price)
    return null;
  return Math.abs(price * shares - amount) <= Math.max(0.01, amount * 0.000001) ? +amount : null;
}

export function parseAuctions(data, code) {
  const amounts = {};
  if (data?.code !== code) return amounts;
  for (const row of data.trends || []) {
    const [time, , price, high, low, volume, amount] = row.split(",");
    if (!/^\d{4}-\d{2}-\d{2} 09:30$/.test(time)) continue;
    const value = openingAmount(price, high, low, Number(volume) * 100, amount);
    if (value) amounts[time.slice(0, 10)] = value;
  }
  return amounts;
}

const pending = new Map();
async function retrieve(code) {
  const secid = (code.startsWith("6") ? "1." : "0.") + code;
  const r = await get(
    "https://push2his.eastmoney.com/api/qt/stock/trends2/get?ndays=5&iscr=0&iscca=1&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&secid=" +
      secid,
    "https://quote.eastmoney.com/",
  );
  return parseAuctions((await r.json()).data, code);
}

// Tencent's first 09:30 point reports the opening match separately. Accept
// only a dated, single-price amount consistent with its share volume.
export function parseTencentAuctions(data, code) {
  const key = symbol(code), result = {};
  if (data?.code !== 0 || !Array.isArray(data?.data?.[key]?.data)) return result;
  for (const day of data.data[key].data) {
    if (!/^\d{8}$/.test(day.date) || !Array.isArray(day.data)) continue;
    const matches = day.data.filter((line) => /^0930\s/.test(line));
    if (matches.length !== 1 || day.data[0] !== matches[0]) continue;
    const fields = matches[0].trim().split(/\s+/);
    if (fields.length !== 4) continue;
    const [, price, lots, amount] = fields;
    const value = openingAmount(price, price, price, Number(lots) * 100, amount);
    if (value) result[`${day.date.slice(0, 4)}-${day.date.slice(4, 6)}-${day.date.slice(6, 8)}`] = value;
  }
  return result;
}

async function retrieveTencent(code) {
  const response = await get("https://web.ifzq.gtimg.cn/appstock/app/day/query?code=" + symbol(code), "https://gu.qq.com/");
  return parseTencentAuctions(await response.json(), code);
}

const auctionSources = [
  { name: "东方财富", load: retrieve },
  { name: "腾讯", load: retrieveTencent },
];
let nextAuctionSource = 0;
export async function retrieveRotating(code, neededDates) {
  const start = nextAuctionSource;
  nextAuctionSource = (start + 1) % auctionSources.length;
  const failures = [], combined = {};
  for (let offset = 0; offset < auctionSources.length; offset++) {
    const index = (start + offset) % auctionSources.length;
    const source = auctionSources[index];
    try {
      const values = await source.load(code);
      if (!Object.keys(values).length) throw Error("未返回有效竞价记录");
      for (const [date, value] of Object.entries(values)) combined[date] ??= value;
      if (neededDates.every((date) => combined[date])) return combined;
    } catch (error) { failures.push(`${source.name}：${error.message}`); }
  }
  if (Object.keys(combined).length) return combined;
  throw Error(failures.join("；"));
}

export async function auctions(codes, dates, recentDays, amounts = {}) {
  const result = {},
    errors = [];
  const queue = [...codes];
  async function worker() {
    while (queue.length) {
      const code = queue.shift();
      const file = path.join(quoteDir, "auctions", code + ".json");
      let values = (await readJSON(file)) || {};
      if (dates.some((d) => recentDays.includes(d) && !amounts[d]?.[code] && !values[d])) {
        try {
          if (!pending.has(code))
            pending.set(code, retrieveRotating(code, dates.filter((date) => recentDays.includes(date) && !amounts[date]?.[code] && !values[date])).finally(() => pending.delete(code)));
          const current = await pending.get(code);
          if (Object.keys(current).length) {
            values = { ...current, ...values };
            await saveJSON(file, values);
          }
        } catch (e) {
          errors.push(code + " " + e.message);
        }
      }
      result[code] = values;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  return { result, errors };
}

export async function archiveClose(date, codes, recentDays) {
  const file = path.join(quoteDir, date + ".json");
  const old = await readJSON(file);
  const rows = old?.quotes || {};
  const missing = codes.filter((code) => !rows[code]?.confirmed);
  const quotes = await liveQuotes(date, missing);
  const { result, errors } = await auctions(codes, [date], recentDays);
  for (const code of codes) {
    const bar = rows[code] || quotes[code];
    if (bar?.confirmed && bar.date === date)
      rows[code] = { ...bar, auction: result[code][date] || bar.auction || null };
  }
  if (Object.keys(rows).length)
    await saveJSON(file, { date, updated_at: new Date().toISOString(), quotes: rows });
  return {
    date,
    total: codes.length,
    missing: codes.filter((code) => !rows[code]?.confirmed),
    missingAuction: codes.filter((code) => !rows[code]?.auction),
    errors,
  };
}

// Only use unadjusted daily bars from completed sessions in the requested range.
export function parseHistory(data, code, dates) {
  const bars = {};
  if (data?.code !== code) return bars;
  for (const line of data.klines || []) {
    const [date, ...fields] = line.split(",");
    if (!dates.includes(date)) continue;
    const [open, close, high, low, , amount, , pct, change] = fields.map(Number);
    const pre = Math.round((close - change) * 100) / 100;
    if (
      !fields[7] ||
      !fields[8] ||
      !Number.isFinite(pct) ||
      !(
        pre > 0 &&
        open > 0 &&
        close > 0 &&
        low > 0 &&
        low <= Math.min(open, close) &&
        high >= Math.max(open, close)
      ) ||
      Math.abs((close / pre - 1) * 100 - pct) > 0.011
    )
      continue;
    bars[date] = {
      date,
      code,
      open,
      close,
      high,
      low,
      pre,
      amount: positive(amount),
      pct,
      confirmed: true,
      source: "eastmoney",
    };
  }
  return bars;
}

export async function historicalQuotes(code, dates) {
  const file = path.join(quoteDir, "daily", code + ".json");
  const cached = (await readJSON(file)) || {};
  const missing = dates.filter((d) => !cached[d]);
  if (missing.length) {
    const secid = (code.startsWith("6") ? "1." : "0.") + code;
    const beg = missing[0].replaceAll("-", "");
    const end = missing.at(-1).replaceAll("-", "");
    const r = await get(
      "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=" +
        secid +
        "&klt=101&fqt=0&beg=" +
        beg +
        "&end=" +
        end +
        "&lmt=60&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
      "https://quote.eastmoney.com/",
    );
    const valid = parseHistory((await r.json()).data, code, missing);
    if (Object.keys(valid).length) {
      Object.assign(cached, valid);
      await saveJSON(file, cached);
    }
  }
  return dates.map((d) => cached[d]).filter((bar) => bar?.code === code && dates.includes(bar.date));
}
