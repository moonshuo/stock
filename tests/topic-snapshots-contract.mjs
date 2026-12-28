import test from "node:test";
import assert from "node:assert/strict";
import { createNode, duplicate, locate, move, validateTopics } from "../app/lib/topicTree.js";
import {
  liveLadders,
  refreshLadder,
  canvasTree,
  enableDaily,
  project,
  serialize,
  startDay,
  stats,
  category,
  syncLadder,
  associatedCodes,
  advance,
} from "../app/lib/topicSnapshots.js";
import { tradingDays } from "../lib/topic-calendar.js";
import { loadChinaAShareTradingCalendar } from "../lib/ashare-trading-calendar.js";
import { ladderQuotes } from "../lib/topic-market.js";

const a = "2026-09-30",
  b = "2026-10-08",
  c = "2026-10-09";
const stock = (code) => createNode(code, "stock", code);
const view = (n, day) => project(n, {}, day);
const backup = (...topics) => ({ version: 1, topics });
const quotes = (date, ...items) => ({
  date,
  confirmed: true,
  rows: items.map(([code, count]) => ({ code, count, name: code })),
});

test("calendar covers closures, year boundaries and weekends, independent of quote availability", async () => {
  const days = (await Promise.all([2024, 2025, 2026].map(loadChinaAShareTradingCalendar))).flatMap(
    tradingDays,
  );
  for (const [from, to] of [
    ["2024-02-08", "2024-02-19"],
    ["2025-01-27", "2025-02-05"],
    ["2025-12-31", "2026-01-05"],
    ["2026-02-13", "2026-02-24"],
    [a, b],
    [b, c],
    [c, "2026-10-12"],
  ])
    assert.equal(days[days.indexOf(from) + 1], to);
  assert.ok(days.includes("2026-11-24"));
});

test("ordinary conversion, separate selected dates, independent note/style IDs and backup roundtrip", () => {
  const root = createNode("自定义");
  const fixed = createNode("长期");
  const day = createNode("任意名称");
  const other = createNode("其他");
  const s = stock("000573");
  s.notes.push({ id: "note", text: "第一行\n第二行", date: a });
  s.style.bold = true;
  day.children.push(s, createNode("末尾"));
  other.children.push(createNode("保留"));
  enableDaily(day, a, "daily");
  enableDaily(other, a, "daily");
  root.children.push(fixed, day, other);
  const original = serialize(root);
  const copy = project(original, { [day.id]: b }, a);
  assert.equal(copy.children[1].children.length, 0);
  startDay(copy.children[1], a, "inherit", {}, b);
  const inherited = copy.children[1].children[0];
  assert.notEqual(inherited.id, s.id);
  assert.notEqual(inherited.notes[0].id, s.notes[0].id);
  inherited.notes[0].text = "修改";
  inherited.style.bold = false;
  const saved = JSON.parse(JSON.stringify(serialize(copy)));
  assert.deepEqual(saved.children[0], fixed);
  assert.deepEqual(saved.children[2], original.children[2]);
  assert.deepEqual(saved.children[1].dynamic.snapshots[a], original.children[1].dynamic.snapshots[a]);
  assert.deepEqual(view(saved, a).children[1].children, [s, day.children[1]]);
  assert.equal(view(saved, b).children[1].children[0].notes[0].text, "修改");
  validateTopics(backup(saved, duplicate(saved)));
  assert.throws(() => validateTopics(backup(saved), new Set([a])));
  const invalid = structuredClone(saved);
  invalid.children[1].dynamic.snapshots[b].children[0].id = s.id;
  assert.throws(() => validateTopics(backup(invalid)));
  const empty = view(saved, c);
  startDay(empty.children[1], b, "blank", {}, c);
  assert.deepEqual(serialize(empty).children[1].dynamic.snapshots[c].children, []);
  assert.deepEqual(serialize(view(saved, c)), saved);
});

test("ladder inheritance, pending, promotion, deduplication, unlimited heights and missing previous day", () => {
  const ladder = createNode("梯队");
  enableDaily(ladder, a, "ladder");
  category(ladder, 1).children.push(stock("000573"), stock("000573"));
  category(ladder, 6).children.push(stock("603080"));
  category(ladder, 6).title = "改名";
  const saved = serialize(ladder);
  const today = view(saved, b);
  startDay(today, a, "inherit", {}, b);
  const pending = category(today, "pending");
  assert.equal(pending.children.length, 3);
  advance(today, pending.children[0].id, "broken");
  advance(today, pending.children[0].id, "open");
  advance(today, pending.children[0].id, 7);
  const days = serialize(today).dynamic.snapshots;
  assert.deepEqual(stats(days[b], days[a]), {
    total: 1,
    first: 0,
    multi: 1,
    highest: 7,
    rate: 50,
    broken: 1,
    open: 1,
    delta: -1,
  });
  assert.equal(stats(days[a]).rate, null);
  assert.equal(stats(days[a]).delta, null);
  assert.equal(stats(undefined), null);
  assert.deepEqual(days[a], saved.dynamic.snapshots[a]);
});

test("sync respects manual moves, removals, notes, manual additions and as-of membership", () => {
  const n = createNode("分支");
  enableDaily(n, b, "ladder");
  const q = quotes(b, ["000573", 2], ["603080", 1], ["603119", 1]);
  syncLadder(n, q);
  const edit = view(serialize(n), b);
  const first = category(edit, 1);
  move(edit, category(edit, 2).children[0].id, category(edit, "broken").id, "inside");
  first.children.shift();
  first.children[0].notes.push({ id: "review", text: "人工", date: b });
  first.children.push(stock("002472"));
  const saved = serialize(edit);
  const retry = view(saved, b);
  syncLadder(retry, quotes(b, ["000573", 3], ["603080", 2], ["002472", 2]));
  assert.equal(category(retry, "broken").children[0].stock_code, "000573");
  assert.deepEqual(
    category(retry, 1).children.map((s) => s.stock_code),
    ["603119", "002472"],
  );
  assert.equal(category(retry, 1).children[0].notes[0].text, "人工");
  assert.equal(category(retry, 2).children.length, 0);
  assert.equal(associatedCodes(retry, { day: a }).length, 0);
  assert.throws(() => syncLadder(retry, quotes(c)));
  const future = view(saved, c);
  startDay(future, b, "inherit", {}, c);
  syncLadder(future, quotes(c, ["002472", 1]));
  assert.equal(category(future, 1).children.length, 1);
  assert.ok(locate(future, category(future, 1).children[0].id));
});

test("quote adapter checks dated pools, exact consecutive count, provisional close and missing data", async () => {
  const codes = ["000573", "603080"];
  const calls = [];
  const load = async (date) => {
    calls.push(date);
    const stocks = codes.map((code) => ({ code, name: code }));
    return {
      date,
      stocks,
      limitUpStocks: date === a ? [] : date === b ? stocks.slice(0, 1) : stocks,
      snapshot: { closing_confirmed: date !== c },
    };
  };
  const result = await ladderQuotes([a, b, c, "2026-10-12"], c, codes, load);
  assert.deepEqual(calls, [c, b, a]);
  assert.equal(result.confirmed, false);
  assert.deepEqual(
    result.rows.map((s) => s.count),
    [2, 1],
  );
  await assert.rejects(
    ladderQuotes([a, b, c], c, codes, () => load(b)),
    /日期/,
  );
  await assert.rejects(
    ladderQuotes([a, b, c], c, codes, async (date) => (date === b ? { error: "无行情" } : load(date))),
    /无行情/,
  );
  await assert.rejects(ladderQuotes([b, c], c, codes, load), /日历不足/);
});

test("ladder includes exploded limit-ups as open, handles float32/intraday cracks and excludes near-misses", async () => {
  const days = [a, b, c];
  const byDay = {
    [a]: [
      { code: "603906", name: "龙蟠科技", preClose: 13.87, open: 13.9, high: 13.91, low: 13.38, price: 13.55, changePct: -2.31, isLimitUp: false },
      { code: "002785", name: "万里石", preClose: 25.0, open: 25.0, high: 27.5, low: 24.8, price: 26.0, changePct: 4.0, isLimitUp: false },
      { code: "688435", name: "英方软件", preClose: 34.34, open: 35.0, high: 41.21, low: 34.5, price: 37.94, changePct: 10.48, isLimitUp: false },
      { code: "300476", name: "胜宏科技", preClose: 200.0, open: 200.0, high: 205.0, low: 198.0, price: 201.0, changePct: 0.5, isLimitUp: false },
      { code: "301999", name: "N新股", preClose: 20.0, open: 35.0, high: 45.0, low: 30.0, price: 38.0, changePct: 90.0, isLimitUp: true },
    ],
    [b]: [
      // Float32 representation from parquet: sealed first board on day b
      { code: "603906", name: "龙蟠科技", preClose: 13.550000190734863, open: 13.67, high: 14.90999984741211, low: 13.47, price: 14.90999984741211, changePct: 10.04, isLimitUp: true },
      // Exploded on day b -> must NOT count toward consecutive height if sealed on day c
      { code: "002785", name: "万里石", preClose: 26.0, open: 26.2, high: 28.6, low: 26.0, price: 27.36, changePct: 5.23, isLimitUp: false },
      { code: "688435", name: "英方软件", preClose: 37.94, open: 38.0, high: 39.0, low: 37.0, price: 38.0, changePct: 0.16, isLimitUp: false },
      { code: "300476", name: "胜宏科技", preClose: 201.0, open: 201.0, high: 218.0, low: 200.0, price: 216.57, changePct: 7.75, isLimitUp: false },
      { code: "301999", name: "C新股", preClose: 38.0, open: 40.0, high: 50.0, low: 37.0, price: 42.0, changePct: 10.53, isLimitUp: false },
    ],
    [c]: [
      // Real 2026-12-28 float32 values: touched 16.40 limit, cracked to 16.38 (+9.86% >= 9.8 threshold!)
      { code: "603906", name: "龙蟠科技", preClose: 14.90999984741211, open: 15.52, high: 16.399999618530273, low: 15.51, price: 16.3799991607666, changePct: 9.86, isLimitUp: true },
      // Sealed on day c after exploding on day b -> must be 首板 (1), not 二板 (2)
      { code: "002785", name: "万里石", preClose: 27.360000610351562, open: 27.36, high: 30.100000381469727, low: 27.03, price: 30.100000381469727, changePct: 10.01, isLimitUp: true },
      // 20cm exploded board
      { code: "688435", name: "英方软件", preClose: 38.0, open: 39.0, high: 45.6, low: 38.8, price: 41.0, changePct: 7.89, isLimitUp: false },
      // Real 300476 near-miss: +19.59% (>= 19.5) but high 259.87 < upper 259.88 -> neither sealed nor open
      { code: "300476", name: "胜宏科技", preClose: 216.57000732421875, open: 258.79, high: 259.8699951171875, low: 212.0, price: 259.0, changePct: 19.59, isLimitUp: true },
      // Price-limitless C-prefix stock whose high exceeded 20% -> neither sealed nor open
      { code: "301999", name: "C新股", preClose: 42.0, open: 43.0, high: 55.0, low: 42.0, price: 48.0, changePct: 14.29, isLimitUp: false },
    ],
  };
  const load = async (date) => ({
    date,
    stocks: byDay[date],
    limitUpStocks: byDay[date].filter((s) => s.isLimitUp),
    snapshot: { closing_confirmed: true },
  });
  const codes = ["603906", "002785", "688435", "300476", "301999"];
  const result = await ladderQuotes(days, c, codes, load);
  assert.deepEqual(result.rows, [
    { code: "603906", name: "龙蟠科技", count: "open" },
    { code: "002785", name: "万里石", count: 1 },
    { code: "688435", name: "英方软件", count: "open" },
  ]);

  const ladder = createNode("涨停梯队");
  enableDaily(ladder, c, "ladder");
  // Intraday sealed -> exploded -> stats verification
  assert.ok(refreshLadder(ladder, { date: c, confirmed: false, unavailable: [], rows: [{ code: "603906", name: "龙蟠科技", count: 2 }] }));
  assert.equal(category(ladder, 2).children.length, 1);
  assert.ok(refreshLadder(ladder, { ...result, confirmed: false }));
  assert.equal(category(ladder, 2).children.length, 0);
  assert.deepEqual(category(ladder, "open").children.map((n) => n.stock_code), ["603906", "688435"]);
  assert.deepEqual(category(ladder, 1).children.map((n) => n.stock_code), ["002785"]);
  const snap = serialize(ladder).dynamic.snapshots[c];
  assert.deepEqual(stats(snap), {
    total: 1,
    first: 1,
    multi: 0,
    highest: 1,
    rate: null,
    broken: 0,
    open: 2,
    delta: null,
  });
});

test("empty ladder levels disappear from layout without deleting snapshot data", () => {
  const ladder = createNode("任意名称");
  enableDaily(ladder, a, "ladder");
  const third = category(ladder, 3);
  const fourth = category(ladder, 4);
  third.style.bold = true;
  fourth.children.push(stock("000573"));
  const other = createNode("三板");
  ladder.children.push(other);
  const before = serialize(ladder);
  assert.deepEqual(canvasTree(ladder).children, [fourth, other]);
  assert.deepEqual(canvasTree(ladder, ladder.id).children, ladder.children);
  assert.deepEqual(serialize(ladder), before);
  move(ladder, fourth.children[0].id, third.id, "inside");
  assert.deepEqual(canvasTree(ladder).children, [third, other]);
  assert.equal(canvasTree(ladder).children[0].style.bold, true);
  fourth.notes.push({ id: "note", date: a, text: "保留复盘" });
  assert.deepEqual(canvasTree(ladder).children, [third, fourth, other]);
  const ordinary = createNode("三板");
  ordinary.children.push(createNode("待确认"));
  assert.deepEqual(canvasTree(ordinary), ordinary);
});

test("a topic remembers a removed constituent without leaking it to earlier dates or other topics", () => {
  const ladder = createNode("任意题材");
  enableDaily(ladder, b, "ladder");
  category(ladder, 3).children.push(stock("603178"));
  const added = serialize(ladder);
  const edited = view(added, b);
  category(edited, 3).children.length = 0;
  const saved = JSON.parse(JSON.stringify(serialize(edited)));
  assert.deepEqual(associatedCodes(saved, { day: c }), ["603178"]);
  assert.deepEqual(associatedCodes(saved, { day: a }), []);
  assert.deepEqual(associatedCodes(createNode("其他"), { day: c }), []);
  const same = view(saved, b);
  syncLadder(same, quotes(b, ["603178", 3]));
  assert.equal(category(same, 3).children.length, 0);
  const later = view(saved, c);
  syncLadder(later, quotes(c, ["603178", 1]));
  assert.equal(category(later, 1).children.length, 1);
  validateTopics(backup(saved, duplicate(saved)));
});

test("a known non-limit-up leaves the inherited ladder, missing data and manual pins survive", () => {
  const ladder = createNode("题材");
  enableDaily(ladder, a, "ladder");
  category(ladder, 3).children.push(stock("603178"), stock("000573"));
  const yesterday = serialize(ladder);
  const today = view(yesterday, b);
  startDay(today, a, "inherit", {}, b);
  category(today, 2).children.push(stock("603080"));
  syncLadder(today, { ...quotes(b), unavailable: ["000573"] });
  assert.deepEqual(
    category(today, "pending").children.map((n) => n.stock_code),
    ["000573"],
  );
  assert.equal(category(today, 2).children.length, 1);
  assert.equal(category(view(yesterday, a), 3).children.length, 2);
});

test("live refresh ignores history and archived ladders, is idempotent and remembers legacy members", () => {
  const root = createNode("自定义");
  const ladder = createNode("梯队");
  root.children.push(ladder);
  enableDaily(ladder, a, "ladder");
  category(ladder, 1).children.push(stock("603178"));
  const legacy = serialize(root);
  delete legacy.memberSince;
  const today = view(legacy, b);
  assert.deepEqual(liveLadders(today, b), [ladder.id]);
  assert.deepEqual(liveLadders(today, c), []);
  assert.deepEqual(associatedCodes(today, { day: b }), ["603178"]);
  const q = { ...quotes(b, ["603178", 2]), confirmed: false };
  assert.ok(refreshLadder(today.children[0], q));
  const saved = serialize(today, legacy, b);
  const current = view(saved, b);
  assert.equal(refreshLadder(current.children[0], q), false);
  assert.deepEqual(serialize(current), saved);
  assert.ok(refreshLadder(current.children[0], quotes(b)));
  const after = serialize(current, saved, b);
  assert.deepEqual(after.children[0].dynamic.snapshots[a], legacy.children[0].dynamic.snapshots[a]);
  assert.deepEqual(associatedCodes(after, { day: c }), ["603178"]);
  after.children[0].dynamic.snapshots[b].archived_at = new Date().toISOString();
  const archived = view(after, b);
  assert.deepEqual(liveLadders(archived, b), []);
  assert.equal(refreshLadder(archived.children[0], q), false);
  assert.deepEqual(serialize(archived), after);
});
