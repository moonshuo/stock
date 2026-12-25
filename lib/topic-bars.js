import { archiveFile } from "./auction-archive.js";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { auctions, historicalQuotes, liveQuotes, openingAmount, quoteDir, readJSON } from "./topic-quotes.js";

const require = createRequire(path.join(process.cwd(), "package.json"));
const duckdb = require("duckdb");
const round = (value) => Math.round(value * 100) / 100;
const slots = new Set([
  ...Array.from({ length: 25 }, (_, i) => 570 + i * 5),
  ...Array.from({ length: 24 }, (_, i) => 785 + i * 5),
]);
const clock = (t) => {
  const match = String(t).match(/(?:T|\s)(\d{2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
};

// The local archive has two layouts. A single row is cumulative, while a
// complete 49-point file stores separate intervals with a standalone open.
export function dailyBar(rows, date, code, allowLive = false) {
  const first = rows[0],
    last = rows.at(-1);
  if (!last || !Number.isFinite(clock(last.time))) return null;
  const confirmed = clock(last.time) >= 900;
  if (
    !confirmed &&
    (!allowLive || clock(last.time) < 570 || rows.length !== 1 || !last.time.startsWith(date))
  )
    return null;
  if (rows.some((r) => /^\d{4}-\d{2}-\d{2}/.test(r.time) && r.time.slice(0, 10) !== date)) return null;
  const multi = rows.length > 1;
  if (multi) {
    const times = new Set(rows.map((r) => clock(r.time)));
    if (rows.length !== slots.size || ![...slots].every((m) => times.has(m))) return null;
  }
  const open = round(first.open),
    pre = first.pre > 0 ? round(first.pre) : null,
    close = round(last.close);
  const high = round(Math.max(...rows.map((r) => r.high))),
    low = round(Math.min(...rows.map((r) => r.low)));
  if (!(open > 0 && close > 0 && low > 0 && high >= Math.max(open, close) && low <= Math.min(open, close)))
    return null;
  const amount = rows.every((r) => Number.isFinite(r.amount) && r.amount >= 0)
    ? rows.reduce((s, r) => s + r.amount, 0)
    : null;
  return {
    date,
    code,
    open,
    high,
    low,
    close,
    pre,
    amount: amount || null,
    pct: pre ? (close / pre - 1) * 100 : null,
    confirmed,
    time: confirmed ? undefined : last.time.slice(11, 19),
    source: "parquet",
    auction: multi ? openingAmount(first.close, first.high, first.low, first.vol, first.amount) : null,
  };
}

async function localBars(dates, codes, allowLive = false) {
  const files = dates
    .map((d) => "5分钟数据/" + d.slice(0, 4) + "/" + d.replaceAll("-", "") + ".parquet")
    .filter((f) => existsSync(f));
  if (!files.length) return [];
  const db = new duckdb.Database(":memory:");
  try {
    const query = `select left(code,6) as symbol,replace(date::varchar,'-','') as daykey,
        trade_time::varchar as stamp,open::double as op,high::double as hi,low::double as lo,
        close::double as lastprice,pre_close::double as prev,amount::double as turnover,vol::double as volume
      from read_parquet([${files.map(() => "?").join(",")}],union_by_name=true,filename=true)
      where left(code,6) in (${codes.map(() => "?").join(",")})
      and ends_with(filename,replace(date::varchar,'-','')||'.parquet')
      order by daykey,symbol,stamp`;
    const rows = await new Promise((ok, fail) =>
      db.all(query, ...files, ...codes, (err, rows) => (err ? fail(err) : ok(rows))),
    );
    const groups = new Map();
    for (const row of rows) {
      const key = row.daykey + row.symbol;
      if (!groups.has(key)) groups.set(key, []);
      groups
        .get(key)
        .push({
          time: row.stamp,
          open: row.op,
          high: row.hi,
          low: row.lo,
          close: row.lastprice,
          pre: row.prev,
          amount: row.turnover,
          vol: row.volume,
        });
    }
    const bars = [];
    for (const date of dates)
      for (const code of codes) {
        const group = groups.get(date.replaceAll("-", "") + code);
        if (!group) continue;
        const bar = dailyBar(group, date, code, allowLive);
        if (bar) bars.push(bar);
      }
    return bars;
  } finally {
    db.close();
  }
}

export async function topicBars(calendar, date, codes, count) {
  const { days, today, latest } = calendar;
  const end = days.indexOf(date);
  if (end < 0 || date > latest) throw Error("没有该交易日的行情");
  const dates = days.slice(Math.max(0, end - count + 1), end + 1);
  const recent = days.slice(Math.max(0, days.indexOf(latest) - 4), days.indexOf(latest) + 1);
  const warnings = [];
  const rows = Object.fromEntries(codes.map((code) => [code, {}]));
  const amounts = Object.fromEntries(await Promise.all(dates.map(async d => [d, await readJSON(archiveFile(d))])));
  const archived = await Promise.all(dates.map((d) => readJSON(path.join(quoteDir, d + ".json"))));
  for (const file of archived) {
    if (!file || !dates.includes(file.date)) continue;
    for (const code of codes) {
      const bar = file.quotes?.[code];
      if (bar?.confirmed && bar.date === file.date && bar.code === code) rows[code][file.date] = bar;
    }
  }
  const need = dates.filter((d) => codes.some((c) => !rows[c][d]));
  const current = need.includes(today);
  const past = need.filter((d) => d !== today || calendar.closed);
  const [history, live, opening] = await Promise.all([
    localBars(past, codes),
    current
      ? liveQuotes(today, codes).catch((e) => {
          warnings.push("实时行情暂不可用 · " + e.message);
          return {};
        })
      : {},
    count === 1 && date === today && !calendar.closed
      ? { result: {}, errors: [] }
      : auctions(codes, dates, recent, amounts),
  ]);
  for (const bar of history) rows[bar.code][bar.date] ??= bar;
  for (const bar of Object.values(live)) rows[bar.code][today] ??= bar;
  if (current && !calendar.closed) {
    const missing = codes.filter((code) => !rows[code][today]);
    if (missing.length) {
      for (const bar of await localBars([today], missing, true)) rows[bar.code][today] = bar;
    }
  }
  // Supplement gaps, never replace local OHLC. A matching open and close
  // are required to attach a missing previous close or turnover.
  const queue = [...codes];
  async function supplement() {
    while (queue.length) {
      const code = queue.shift();
      const missing = past.filter(
        (d) => d < today && (!rows[code][d] || (count > 1 && (!rows[code][d].amount || !rows[code][d].pre))),
      );
      if (!missing.length) continue;
      try {
        for (const bar of await historicalQuotes(code, missing)) {
          const local = rows[code][bar.date];
          if (!local) rows[code][bar.date] = bar;
          else if (local.open === bar.open && local.close === bar.close) {
            local.amount ??= bar.amount;
            local.pre ??= bar.pre;
            local.pct ??= bar.pct;
          }
        }
      } catch (e) {
        warnings.push(code + " 历史补充失败 · " + e.message);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, supplement));
  if (opening.errors.length) warnings.push("部分竞价记录暂不可用");
  for (const d of dates) {
    const dir = path.join("data", "historical_quote_corrections", d);
    const corrected = existsSync(dir);
    for (const code of codes) {
      const bar = rows[code][d];
      if (!bar) continue;
      const fix = corrected && (await readJSON(path.join(dir, code + ".json")));
      if (fix?.code === code && fix.date === d)
        Object.assign(bar, {
          open: fix.open,
          close: fix.close,
          high: fix.high,
          low: fix.low,
          pre: fix.pre_close,
          pct: fix.change_pct,
        });
      bar.auction ??= amounts[d]?.[code] || opening.result[code]?.[d] || null;
    }
  }
  return { date, rows, warnings };
}
