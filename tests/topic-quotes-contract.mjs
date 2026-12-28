import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseQuotes, parseHistory, parseAuctions, parseTencentAuctions } from "../lib/topic-quotes.js";
import { dailyBar } from "../lib/topic-bars.js";
import { POST } from "../app/api/custom-topics/quotes/route.js";

const code = "603178",
  date = "2026-12-22";
function ticker(time) {
  const f = Array(38).fill("");
  Object.assign(f, {
    2: code,
    3: "16.62",
    4: "15.11",
    5: "15.24",
    30: time,
    33: "16.62",
    34: "15.24",
    35: "16.62/79827/131310304",
  });
  return 'v_sh603178="' + f.join("~") + '";';
}
test("live quote validates symbol, exact local date and time before marking the close", () => {
  const q = parseQuotes(ticker("20261222133726"), date, [code])[code];
  assert.equal(q.confirmed, false);
  assert.equal(q.pct.toFixed(2), "9.99");
  assert.equal(q.amount, 131310304);
  assert.deepEqual(parseQuotes(ticker("20261221150000"), date, [code]), {});
  assert.deepEqual(parseQuotes(ticker("20261222150000"), date, ["000573"]), {});
  assert.equal(parseQuotes(ticker("20261222145959"), date, [code])[code].confirmed, false);
  assert.equal(parseQuotes(ticker("20261222150000"), date, [code])[code].confirmed, true);
});
test("opening auction uses a dated single-price point only, never the continuous trading bar", () => {
  const data = {
    code,
    trends: [
      "2026-12-22 09:30,15.24,15.24,15.24,15.24,882,1344168.00,15.240",
      "2026-12-22 09:31,15.29,15.32,15.42,15.24,3091,4730179.00,15.32",
      "2026-12-21 09:30,14.98,14.98,14.98,14.98,1140,0,14.980",
      "2026-12-18 09:30,15,15,15.2,14.8,100,150000,15",
    ],
  };
  assert.deepEqual(parseAuctions(data, code), { [date]: 1344168 });
  assert.deepEqual(parseAuctions(data, "000573"), {});
});
test("Tencent auction accepts only the dated first 09:30 single-price amount for the requested symbol", () => {
  const data = { code: 0, data: { sh603178: { data: [
    { date: "20261222", data: ["0930 15.24 882 1344168.00", "0931 15.32 3091 4730179"] },
    { date: "20261221", data: ["0931 15.00 100 150000", "0930 15.00 100 150000"] },
    { date: "20261218", data: ["0930 15.00 100 160000"] },
    { date: "20261217", data: ["0930 15.00 100 150000", "0930 15.00 100 150000"] },
  ] } } };
  assert.deepEqual(parseTencentAuctions(data, code), { [date]: 1344168 });
  assert.deepEqual(parseTencentAuctions(data, "000573"), {});
});
test("auction retrieval falls back to Tencent when the primary source fails", async (t) => {
  const cwd = process.cwd(), tmp = await mkdtemp(join(tmpdir(), "topic-auction-fallback-"));
  try {
    process.chdir(tmp);
    const { auctions } = await import("../lib/topic-quotes.js?fallback-test");
    t.mock.method(globalThis, "fetch", async (url) => {
      if (url.includes("eastmoney")) throw Error("primary unavailable");
      return Response.json({ code: 0, data: { sh603178: { data: [
        { date: "20261222", data: ["0930 15.24 882 1344168.00"] },
      ] } } });
    });
    const result = await auctions([code], [date], [date]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.result[code][date], 1344168);
    assert.equal(JSON.parse(await readFile(join(tmp, "data/topic_quotes/auctions", code + ".json"), "utf8"))[date], 1344168);
  } finally {
    process.chdir(cwd);
    await rm(tmp, { recursive: true, force: true });
  }
});
test("successful requests rotate sources and a failed source tries the other", async (t) => {
  const cwd = process.cwd(), tmp = await mkdtemp(join(tmpdir(), "topic-auction-rotation-"));
  try {
    process.chdir(tmp);
    const { auctions } = await import("../lib/topic-quotes.js?rotation-test");
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      const east = url.includes("eastmoney");
      calls.push(east ? "east" : "tencent");
      if (east) return Response.json({ data: { code, trends: [date + " 09:30,15.24,15.24,15.24,15.24,882,1344168,15.24"] } });
      return Response.json({ code: 0, data: { sz000573: { data: [{ date: "20261222", data: ["0930 10 100 100000"] }] } } });
    });
    assert.equal((await auctions([code], [date], [date])).result[code][date], 1344168);
    assert.equal((await auctions(["000573"], [date], [date])).result["000573"][date], 100000);
    assert.deepEqual(calls, ["east", "tencent"]);
  } finally { process.chdir(cwd); await rm(tmp, { recursive: true, force: true }); }
});
test("valid history never extends beyond the selected day or accepts the wrong security", () => {
  const data = {
    code,
    klines: [
      "2026-12-18,15.14,14.91,15.60,14.71,116861,177499466.00,5.97,0.07,0.01,4.94",
      "2026-12-21,14.98,15.11,15.22,14.63,81729,122397624.00,3.96,1.34,0.20,3.46",
    ],
  };
  assert.deepEqual(Object.keys(parseHistory(data, code, ["2026-12-18"])), ["2026-12-18"]);
  assert.deepEqual(parseHistory(data, "000573", ["2026-12-18"]), {});
});
test("missing previous close keeps OHLC without manufacturing a return; no mixed or partial bars", () => {
  const row = { time: date + " 15:00:00", open: 10, close: 11, high: 11, low: 10, pre: null, amount: 0 };
  const bar = dailyBar([row], date, code);
  assert.equal(bar.pct, null);
  assert.equal(bar.close, 11);
  assert.equal(bar.amount, null);
  assert.equal(bar.auction, null);
  assert.equal(dailyBar([row, row], date, code), null);
  assert.equal(dailyBar([row], "2026-12-21", code), null);
  assert.equal(dailyBar([{ ...row, time: date + " 14:59:59" }], date, code), null);
});
test("local minute archive exposes auction money and the full day's opening price", async () => {
  const response = await POST({ json: () => ({ date: "2025-08-28", codes: [code] }) });
  const data = await response.json();
  assert.equal(response.status, 200);
  const bar = data.rows[code]["2025-08-28"];
  assert.equal(bar.auction, 429678);
  assert.equal(bar.open, 19.71);
  assert.equal(bar.close, 19.53);
  assert.equal(bar.pct.toFixed(2), "-0.86");
  assert.equal(bar.amount, 149743766);
});
test("archive skips provisional quote, persists confirmed close and safely retries", async (t) => {
  const cwd = process.cwd(),
    tmp = await mkdtemp(join(tmpdir(), "topic-close-"));
  try {
    process.chdir(tmp);
    const { archiveClose } = await import("../lib/topic-quotes.js?isolated");
    let clock = "20261222145959";
    t.mock.method(globalThis, "fetch", async (url) =>
      url.includes("gtimg")
        ? new Response(ticker(clock))
        : Response.json({
            data: { code, trends: [date + " 09:30,15.24,15.24,15.24,15.24,882,1344168,15.24"] },
          }),
    );
    const file = join(tmp, "data/topic_quotes", date + ".json");
    const pending = await archiveClose(date, [code], [date]);
    assert.deepEqual(pending.missing, [code]);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    clock = "20261222150002";
    await archiveClose(date, [code], [date]);
    const saved = JSON.parse(await readFile(file, "utf8")).quotes[code];
    assert.equal(saved.auction, 1344168);
    assert.equal(saved.confirmed, true);
    clock = "20261222140000";
    await archiveClose(date, [code], [date]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).quotes[code], saved);
  } finally {
    process.chdir(cwd);
    await rm(tmp, { recursive: true, force: true });
  }
});

test("future plan snapshots clamp quote and daily K-line dates to latest trading day without affecting past dates", async (t) => {
  const { transformSync } = await import("esbuild");
  const React = await import("react");
  const jsxRuntime = await import("react/jsx-runtime");
  const source = (await readFile(new URL("../app/components/TopicQuotes.js", import.meta.url), "utf8"))
    .replace('import "./topicQuotes.css";', "");
  const { code: compiled } = transformSync(source, { loader: "jsx", format: "cjs", jsx: "automatic" });
  const states = [];
  let cursor = 0;
  const effects = [];
  const hooks = {
    ...React,
    useMemo: (fn) => fn(),
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
      return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    },
    useEffect(fn) {
      effects.push(fn);
    },
  };
  const mod = { exports: {} };
  new Function("module", "exports", "require", compiled)(
    mod,
    mod.exports,
    (k) => (k === "react" ? hooks : k === "react/jsx-runtime" ? jsxRuntime : {}),
  );
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return Response.json({
      date: body.date,
      rows: {
        "002785": {
          "2026-12-28": { date: "2026-12-28", code: "002785", open: 27.36, high: 30.1, low: 27.03, close: 30.1, pre: 27.36, pct: 10.01, amount: 193575260, auction: 30096, confirmed: true },
        },
        "000888": {
          "2026-12-24": { date: "2026-12-24", code: "000888", open: 18.2, high: 18.6, low: 18.0, close: 18.46, pre: 18.1, pct: 1.99, amount: 90000000, auction: 500000, confirmed: true },
        },
      },
      warnings: [],
    });
  });

  const calendar = {
    days: ["2026-12-24", "2026-12-25", "2026-12-28", "2026-12-29"],
    latest: "2026-12-28",
    today: "2026-12-28",
    closed: true,
  };
  const futurePlan = {
    id: "obs",
    dynamic: { template: "daily", snapshots: {} },
    day: "2026-12-29",
    collapsed: false,
    children: [
      {
        id: "bat",
        collapsed: false,
        children: [{ id: "wls", stock_code: "002785", collapsed: false, children: [] }],
      },
      {
        id: "hist",
        dynamic: { template: "daily", snapshots: {} },
        day: "2026-12-24",
        collapsed: false,
        children: [{ id: "ems", stock_code: "000888", collapsed: false, children: [] }],
      },
    ],
  };

  cursor = 0;
  const market = mod.exports.useTopicQuotes(futurePlan, calendar);
  assert.equal(market.byId.get("wls"), "2026-12-28");
  assert.equal(market.byId.get("ems"), "2026-12-24");
  while (effects.length) effects.shift()();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    requests.map((r) => [r.date, r.codes, r.count]),
    [
      ["2026-12-28", ["002785"], 1],
      ["2026-12-24", ["000888"], 1],
    ],
  );
});
