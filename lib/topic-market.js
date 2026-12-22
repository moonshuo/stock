// Walk backward only while a matched stock is still in the daily limit-up pool.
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
    const next = new Set();
    for (const s of market.limitUpStocks) {
      if (!active.has(s.code) || next.has(s.code)) continue;
      next.add(s.code);
      if (!rows.has(s.code)) rows.set(s.code, { code: s.code, name: s.name, count: 0 });
      rows.get(s.code).count++;
    }
    active = next;
  }
  return { date, confirmed, unavailable, rows: [...rows.values()] };
}
