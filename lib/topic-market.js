import { stockBoardLabel } from "../app/lib/stockBoard.js";

const rates = { 主板: 10, 创业板: 20, 科创板: 20, 北交所: 30 };
const cents = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null);
const isSpecialListing = (name = "") => /^(?:[NC](?=[^a-z])|退)|退市|退$/i.test(String(name).trim());
const isStName = (name = "") => /^(?:\*?ST|S\*ST|SST)/i.test(String(name).trim());

export function classifyLimitBoard(stock, date = "") {
  if (!stock || stock.noPriceLimit) return null;
  const label = stock.quoteName || stock.name || "";
  if (isSpecialListing(label)) return null;
  const base = cents(stock.preClose),
    high = cents(stock.high),
    close = cents(stock.price ?? stock.close);
  if (!base || !high || !close || close > high) return null;
  const open = cents(stock.open),
    low = cents(stock.low);
  if ((open && open > high) || (low && (low > close || (open && low > open)))) return null;
  const board = stockBoardLabel(stock.code);
  const baseRate = rates[board];
  if (!baseRate) return null;
  const historicalSt = board === "主板" && Boolean(date) && date < "2026-07-06";
  const rate = historicalSt && isStName(label) ? 5 : baseRate;
  const upper = Math.max(base + 1, Math.floor((base * (100 + rate) + 50) / 100));
  if (high > upper) return null;
  if (close === upper) return "sealed";
  if (high === upper) return "open";
  return null;
}

// Walk backward only while a matched stock is still in the daily sealed limit-up pool.
// Target-day exploded limit-ups (touched exact upper limit and closed/traded lower) enter "open".
export async function ladderQuotes(days, date, codes, load) {
  const index = days.indexOf(date);
  if (index < 0) throw Error("所选日期不是可用交易日");
  let active = new Set(codes);
  const rows = new Map();
  let confirmed = false;
  let unavailable = [];
  for (let i = index; active.size; i--) {
    if (i < 0) throw Error("交易日历不足，无法确认连续板数");
    const day = days[i];
    const market = await load(day, { strictTradingDay: true, localOnly: i !== index });
    if (market.error || market.date !== day || !market.stocks?.length || !Array.isArray(market.limitUpStocks))
      throw Error(market.error || day + " 行情缺失或日期不一致");
    if (i === index) confirmed = !!market.snapshot?.closing_confirmed;
    else if (!market.snapshot?.closing_confirmed) throw Error(day + " 缺少收盘确认行情");
    const quoted = new Set(market.stocks.map((s) => s.code));
    if (i === index) unavailable = codes.filter((code) => !quoted.has(code));
    for (const code of active) {
      if (!quoted.has(code) && i !== index) throw Error(day + " 缺少 " + code + " 行情，无法确认连板数");
    }
    const limitSet = new Set(market.limitUpStocks.map((s) => s.code));
    const seen = new Set();
    const next = new Set();
    for (const s of market.stocks) {
      if (!active.has(s.code) || seen.has(s.code)) continue;
      seen.add(s.code);
      const hasPrices = Boolean(cents(s.preClose) && cents(s.high) && cents(s.price ?? s.close));
      const status = hasPrices ? classifyLimitBoard(s, day) : limitSet.has(s.code) ? "sealed" : null;
      if (status === "sealed") {
        next.add(s.code);
        if (!rows.has(s.code)) rows.set(s.code, { code: s.code, name: s.name, count: 0 });
        rows.get(s.code).count++;
      } else if (status === "open" && i === index) {
        rows.set(s.code, { code: s.code, name: s.name, count: "open" });
      }
    }
    active = next;
  }
  return { date, confirmed, unavailable, rows: [...rows.values()] };
}
