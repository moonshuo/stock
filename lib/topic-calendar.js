import { readdir } from "node:fs/promises";
import { loadChinaAShareTradingCalendar } from "./ashare-trading-calendar.js";

// Older local caches contain only National Day. Supplement with the SSE annual
// notices without changing the calendar used by the existing analysis modules.
// https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20231226_5733941.shtml
// https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20241223_10767110.shtml
const closures = {
  2024: "0101 0209-0217 0404-0406 0501-0505 0610 0915-0917 1001-1007",
  2025: "0101 0128-0204 0404-0406 0501-0505 0531-0602 1001-1008",
};

export function tradingDays({ year, closed_dates }) {
  const ranges = (closures[year] || "").split(" ").map((s) => s.split("-"));
  const days = [];
  for (
    let d = new Date(Date.UTC(year, 0, 1));
    d.getUTCFullYear() === year;
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    const date = d.toISOString().slice(0, 10);
    const md = date.slice(5).replace("-", "");
    if (
      d.getUTCDay() % 6 &&
      !closed_dates.includes(date) &&
      !ranges.some(([start, end = start]) => start <= md && md <= end)
    )
      days.push(date);
  }
  return days;
}

let calendarMemo = null;

export async function topicCalendar() {
  const now = new Date(Date.now() + 8 * 3600000).toISOString();
  const today = now.slice(0, 10);
  const closed = now.slice(11, 16) >= "15:00";
  const files = (await readdir("data/ashare_trading_calendar")).filter((f) => /^\d{4}\.json$/.test(f)).sort();
  const sig = `${today}|${closed ? 1 : 0}|${files.join(",")}`;
  if (calendarMemo?.sig === sig) return calendarMemo.value;
  const years = new Set(files.map((f) => f.slice(0, 4)));
  years.add(today.slice(0, 4));
  const calendars = await Promise.all([...years].sort().map(loadChinaAShareTradingCalendar));
  const days = calendars.flatMap(tradingDays);
  const latest = days.findLast((d) => d <= today);
  if (!latest) throw Error("缺少最近交易日数据");
  const value = { days, latest, today, closed };
  calendarMemo = { sig, value };
  return value;
}
