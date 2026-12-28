import { useEffect, useMemo, useState } from "react";
import "./topicQuotes.css";

const price = (n) => (Number.isFinite(n) ? n.toFixed(2) : "—");
const pct = (n) => (Number.isFinite(n) ? (n > 0 ? "+" : "") + price(n) + "%" : "—");
const money = (n) =>
  !Number.isFinite(n)
    ? "—"
    : n >= 1e8
      ? price(n / 1e8) + "亿"
      : n >= 1e4
        ? price(n / 1e4) + "万"
        : n.toLocaleString("zh-CN") + "元";
const tone = (n) => (n > 0 ? "tm-up" : n < 0 ? "tm-down" : "");

async function request(date, codes, count, signal) {
  const response = await fetch("/api/custom-topics/quotes", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, codes, count }),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

// Node ID determines the date, while only identical (date, code) pairs share a request.
export function useTopicQuotes(root, calendar) {
  const [quotes, setQuotes] = useState({});
  const { byId, query } = useMemo(() => {
    const byId = new Map(),
      groups = new Map();
    function visit(n, day) {
      const raw = n.dynamic ? n.day : day;
      const date = raw && raw > calendar.latest ? calendar.latest : raw;
      if (n.stock_code && date) {
        byId.set(n.id, date);
        if (!groups.has(date)) groups.set(date, new Set());
        groups.get(date).add(n.stock_code);
      }
      if (!n.collapsed) n.children.forEach((child) => visit(child, date));
    }
    if (root && calendar) visit(root, calendar.latest);
    return { byId, query: JSON.stringify([...groups].map(([date, set]) => [date, [...set].sort()])) };
  }, [root, calendar?.latest]);
  useEffect(() => {
    const controller = new AbortController();
    const groups = JSON.parse(query);
    const timers = new Set();
    async function load(date, codes) {
      if (controller.signal.aborted) return;
      let complete = false;
      try {
        if (date > calendar.latest) return;
        const data = await request(date, codes, 1, controller.signal);
        const day = {};
        for (const code of codes)
          day[code] = data.rows[code]?.[date] || { error: data.warnings[0] || "暂无该日行情" };
        complete = codes.every((c) => day[c].confirmed);
        if (!controller.signal.aborted) setQuotes((prev) => ({ ...prev, [date]: day }));
      } catch (e) {
        if (!controller.signal.aborted)
          setQuotes((prev) => ({
            ...prev,
            [date]: Object.fromEntries(codes.map((c) => [c, { error: e.message }])),
          }));
      } finally {
        if (!controller.signal.aborted && date === calendar.today && !complete) {
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              load(date, codes);
            },
            calendar.closed ? 300000 : 30000,
          );
          timers.add(timer);
        }
      }
    }
    for (const [date, codes] of groups) load(date, codes);
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
    };
  }, [query, calendar?.latest, calendar?.today, calendar?.closed]);
  return { byId, quotes };
}

export function NodeQuote({ node, market }) {
  const day = market.byId.get(node.id);
  const q = market.quotes[day]?.[node.stock_code];
  const description =
    q?.error ||
    (!q ? "暂无行情" : (q.time || "收盘") + "　竞价额 " + money(q.auction) + "　成交额 " + money(q.amount));
  return (
    <span className="tm-node-quote" title={day + "　" + description}>
      <b className={tone(q?.pct)}>{pct(q?.pct)}</b>
      {q?.confirmed && <span>竞 {money(q.auction)}</span>}
    </span>
  );
}

function Candles({ bars, active, pick }) {
  const high = Math.max(...bars.map((b) => b.high)),
    low = Math.min(...bars.map((b) => b.low));
  const y = (v) => 12 + ((high - v) / Math.max(0.01, high - low)) * 128;
  const step = 352 / bars.length;
  const maxAmount = Math.max(...bars.map((b) => b.amount || 0), 1);
  return (
    <svg className="tm-candles" viewBox="0 0 408 202" role="group" aria-label="历史日 K 与成交额">
      {[high, (high + low) / 2, low].map((p, i) => (
        <g key={i}>
          <line x1="44" x2="396" y1={y(p)} y2={y(p)} stroke="#dfe5f0" strokeDasharray="3 3" />
          <text x="39" y={y(p) + 4} textAnchor="end">
            {price(p)}
          </text>
        </g>
      ))}
      {bars.map((bar, i) => {
        const x = 44 + step * (i + 0.5),
          w = step * 0.62;
        const height = ((bar.amount || 0) / maxAmount) * 28;
        return (
          <g
            key={bar.date}
            className={tone(bar.close - bar.open)}
            role="button"
            aria-label={bar.date}
            tabIndex={0}
            onClick={() => pick(bar.date)}
            onKeyDown={(e) => {
              if (["Enter", " "].includes(e.key)) {
                e.preventDefault();
                e.stopPropagation();
                pick(bar.date);
              }
            }}
          >
            <rect
              x={x - step / 2}
              width={step}
              y="4"
              height="178"
              fill={active === bar.date ? "#e5edff" : "transparent"}
            />
            <path stroke="currentColor" d={`M${x} ${y(bar.high)}V${y(bar.low)}`} />
            <rect
              x={x - w / 2}
              width={w}
              y={y(Math.max(bar.open, bar.close))}
              height={Math.max(1, y(Math.min(bar.open, bar.close)) - y(Math.max(bar.open, bar.close)))}
              fill="currentColor"
            />
            <rect
              x={x - w / 2}
              width={w}
              y={182 - height}
              height={height}
              fill="currentColor"
              opacity="0.55"
            />
          </g>
        );
      })}
      <text x="44" y="198">
        {bars[0].date}
      </text>
      <text x="396" y="198" textAnchor="end">
        {bars.at(-1).date}
      </text>
    </svg>
  );
}

export function StockDays({ code, day, quote }) {
  const [count, setCount] = useState(20);
  const [picked, pick] = useState(day);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    pick(day);
    request(day, [code], count, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setData(r);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [code, day, count]);
  const records = { ...data?.rows?.[code] };
  if (
    quote?.date === day &&
    (!records[day] || quote.time > records[day].time || (quote.confirmed && !records[day].confirmed))
  )
    records[day] = { ...quote, auction: quote.auction ?? records[day]?.auction };
  const bars = Object.values(records).sort((a, b) => a.date.localeCompare(b.date));
  const activeDay = records[picked] ? picked : bars.at(-1)?.date || picked;
  const bar = records[activeDay];
  return (
    <section className="tm-stock-days">
      <div className="tm-line">
        <strong>历史日 K</strong>
        {[20, 60].map((n) => (
          <button key={n} className={count === n ? "chosen" : ""} onClick={() => setCount(n)}>
            近{n}日
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>读取行情中…</p>
      ) : (
        <>
          <div className="tm-line">
            <time>{activeDay}</time>
            {bar && (
              <>
                <b className={tone(bar.pct)}>
                  {price(bar.close)}　{pct(bar.pct)}
                </b>
                <small>{bar.confirmed ? "收盘" : bar.time + " 盘中"}</small>
              </>
            )}
          </div>
          {bar ? (
            <dl>
              {[
                ["开盘", price(bar.open)],
                ["最高", price(bar.high)],
                ["最低", price(bar.low)],
                ["昨收", price(bar.pre)],
                ["竞价金额", money(bar.auction)],
                ["成交额", money(bar.amount)],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>所选交易日暂无可用行情</p>
          )}
          {!!bars.length && <Candles bars={bars} active={activeDay} pick={pick} />}
          <small>点击 K 线查看当日明细 · 缺少的交易日不绘制</small>
          <div className="tm-bar-table">
            <table>
              <thead>
                <tr>
                  <th>日期</th>
                  <th>收盘 / 最新</th>
                  <th>涨跌幅</th>
                  <th>竞价金额</th>
                  <th>成交额</th>
                </tr>
              </thead>
              <tbody>
                {bars
                  .slice()
                  .reverse()
                  .map((b) => (
                    <tr
                      key={b.date}
                      className={b.date === activeDay ? "chosen" : ""}
                      onClick={() => pick(b.date)}
                    >
                      <td>{b.date.slice(5)}</td>
                      <td>{price(b.close)}</td>
                      <td className={tone(b.pct)}>{pct(b.pct)}</td>
                      <td>{money(b.auction)}</td>
                      <td>{money(b.amount)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <small>竞价金额为开盘集合竞价成交额。缺失显示 —</small>
          {data.warnings.map((w) => (
            <small key={w}>{w}</small>
          ))}
        </>
      )}
    </section>
  );
}
