import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseQuotes, parseHistory, parseAuctions } from "../lib/topic-quotes.js";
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
