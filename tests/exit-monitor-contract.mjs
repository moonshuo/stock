import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeIntradayExhaustion,
  detectMarketSession,
  estimateVwap,
  evaluateHoldingExit,
} from "../lib/exit-monitor-score.js";

function makeMinuteRows(specs) {
  let cumVol = 0;
  let cumAmt = 0;
  return specs.map(([time, price, minAmt]) => {
    const minVol = Math.round(minAmt / (price * 100)); // hands
    cumVol += minVol;
    cumAmt += minAmt;
    return { time, price, cumVol, cumAmt, minVol, minAmt };
  });
}

test("detectMarketSession 正确识别交易时段", () => {
  assert.equal(detectMarketSession("20261231092500", false).key, "auction");
  assert.equal(detectMarketSession("20261231100500", false).key, "early");
  assert.equal(detectMarketSession("20261231133000", false).key, "midday");
  assert.equal(detectMarketSession("20261231144500", false).key, "late");
  assert.equal(detectMarketSession("20261231150000", false).key, "post");
  assert.equal(detectMarketSession("20261231100500", true).key, "post");
});

test("estimateVwap 兼容手与股量纲", () => {
  assert.equal(estimateVwap({ amount: 10000000, vol: 1000000, low: 9.5, high: 10.5 }), 10);
  assert.equal(estimateVwap({ amount: 10000000, vol: 10000, low: 9.5, high: 10.5 }), 10);
  assert.equal(estimateVwap({ amount: 0, vol: 10000, low: 9.5, high: 10.5 }), null);
});

test("硬止损触发红色立即清仓", () => {
  const res = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", costPrice: 10, mode: "relay", stopLossPct: -5 },
    quote: { preClose: 9.8, open: 9.6, close: 9.4, high: 9.7, low: 9.35, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.2, prevLow: 9.0, prevWasLimitUp: false },
    session: { key: "early", label: "早盘黄金1小时" },
  });
  assert.equal(res.level, "red");
  assert.ok(res.reasons.some((r) => r.tag === "止损"));
});

test("竞价不及预期：大幅低开直接红灯；低开且多头锚走弱直接红灯；小幅低开板块健康橙灯", () => {
  const bigGapDown = evaluateHoldingExit({
    holding: { code: "002105", name: "信隆健康", mode: "relay" },
    quote: { preClose: 10.0, open: 9.7, close: 9.7, high: 9.7, low: 9.7, amount: 0, vol: 0 },
    history: { ma5: 9.2, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    session: { key: "auction", label: "09:25 竞价定盘" },
  });
  assert.equal(bigGapDown.level, "red");
  assert.ok(bigGapDown.reasons.some((r) => r.tag === "竞价"));

  const weakSector = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 9.85, close: 9.85, high: 9.85, low: 9.85, amount: 0, vol: 0 },
    history: { ma5: 9.2, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    peers: { topBulls: [{ code: "603169", name: "兰石重装", pct: -1.2 }], topBears: [] },
    session: { key: "auction", label: "09:25 竞价定盘" },
  });
  assert.equal(weakSector.level, "red");
  assert.ok(weakSector.reasons.some((r) => r.tag === "竞价"));

  const smallGapHealthy = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 9.85, close: 9.92, high: 10.0, low: 9.8, amount: 0, vol: 0 },
    history: { ma5: 9.4, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    peers: { topBulls: [{ code: "603169", name: "兰石重装", pct: 2.1 }], topBears: [] },
    session: { key: "auction", label: "09:25 竞价定盘" },
  });
  assert.equal(smallGapHealthy.level, "orange");
  assert.ok(smallGapHealthy.reasons.some((r) => r.tag === "竞价"));
});

test("analyzeIntradayExhaustion：首次上攻衰竭 -> 橙灯先走一部分；反包再衰竭 -> 红灯全清", () => {
  const wave1Rows = makeMinuteRows([
    ["0930", 10.2, 50_000_000],
    ["0931", 10.45, 60_000_000],
    ["0935", 10.50, 50_000_000], // wave1 high +5.0%
    ["0936", 10.42, 15_000_000],
    ["0937", 10.40, 12_000_000],
    ["0938", 10.38, 10_000_000],
    ["0939", 10.34, 9_000_000],  // minsSinceHigh=4, dd=1.6%, fading -> Wave 1!
  ]);
  const ex1 = analyzeIntradayExhaustion(wave1Rows, { preClose: 10.0, limitRatio: 10, prevAmt: 300_000_000 });
  assert.equal(ex1.exhaustionCount, 1);
  assert.equal(ex1.exhaustionEvents[0].time, "09:39");

  const res1 = evaluateHoldingExit({
    holding: { code: "603906", name: "龙蟠科技", mode: "relay" },
    quote: { preClose: 10.0, open: 10.2, close: 10.34, high: 10.5, low: 10.2, amount: ex1.cumAmt, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true, prevAmt: 300_000_000 },
    session: { key: "early", label: "早盘黄金1小时" },
    intraday: ex1,
  });
  assert.equal(res1.level, "orange");
  assert.equal(res1.actionLabel, "减仓 / 先走一部分");
  assert.ok(res1.reasons.some((r) => r.tag === "早盘"));

  const wave2Rows = makeMinuteRows([
    ...wave1Rows.map((r) => [r.time, r.price, r.minAmt]),
    ["1310", 10.60, 40_000_000], // > 10.5 * 1.005 -> re-arm wave 2
    ["1311", 10.80, 50_000_000], // wave2 high +8.0%
    ["1312", 10.70, 15_000_000],
    ["1313", 10.65, 10_000_000],
    ["1314", 10.62, 9_000_000],
    ["1315", 10.60, 8_000_000],
    ["1316", 10.58, 7_000_000],  // minsSinceHigh=5, dd=2.2%, fading -> Wave 2!
  ]);
  const ex2 = analyzeIntradayExhaustion(wave2Rows, { preClose: 10.0, limitRatio: 10, prevAmt: 300_000_000 });
  assert.equal(ex2.exhaustionCount, 2);

  const res2 = evaluateHoldingExit({
    holding: { code: "603906", name: "龙蟠科技", mode: "relay" },
    quote: { preClose: 10.0, open: 10.2, close: 10.58, high: 10.8, low: 10.2, amount: ex2.cumAmt, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true, prevAmt: 300_000_000 },
    session: { key: "midday", label: "盘中持续监控" },
    intraday: ex2,
  });
  assert.equal(res2.level, "red");
  assert.equal(res2.actionLabel, "立即清仓");
  assert.ok(res2.reasons.some((r) => r.tag === "盘中" && r.text.includes("第 2 次上攻衰竭")));
});

test("炸板冷却：瞬时开板 1 分钟不误杀，连续 5 分钟未回封触发红灯", () => {
  const flashRows = makeMinuteRows([
    ["0930", 11.0, 50_000_000],
    ["0931", 10.7, 20_000_000], // unsealed 1 min
  ]);
  const exFlash = analyzeIntradayExhaustion(flashRows, { preClose: 10.0, limitRatio: 10 });
  assert.equal(exFlash.unsealedStreak, 1);
  const resFlash = evaluateHoldingExit({
    holding: { code: "603169", name: "兰石重装", mode: "relay" },
    quote: { preClose: 10.0, open: 11.0, close: 10.7, high: 11.0, low: 10.7, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true },
    session: { key: "early", label: "早盘黄金1小时" },
    intraday: exFlash,
  });
  assert.notEqual(resFlash.level, "red");

  const bombRows = makeMinuteRows([
    ["0930", 11.0, 50_000_000],
    ["0931", 10.7, 10_000_000],
    ["0932", 10.68, 10_000_000],
    ["0933", 10.65, 10_000_000],
    ["0934", 10.62, 10_000_000],
    ["0935", 10.60, 10_000_000], // unsealed 5 mins
  ]);
  const exBomb = analyzeIntradayExhaustion(bombRows, { preClose: 10.0, limitRatio: 10 });
  assert.equal(exBomb.unsealedStreak, 5);
  const resBomb = evaluateHoldingExit({
    holding: { code: "603169", name: "兰石重装", mode: "relay" },
    quote: { preClose: 10.0, open: 11.0, close: 10.6, high: 11.0, low: 10.6, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true },
    session: { key: "early", label: "早盘黄金1小时" },
    intraday: exBomb,
  });
  assert.equal(resBomb.level, "red");
  assert.ok(resBomb.reasons.some((r) => r.tag === "炸板"));
});

test("早盘 09:40 洗盘破均线仅橙灯警戒；10:15 后持续破均线触发红灯清仓", () => {
  const earlyWash = makeMinuteRows([
    ["0930", 10.2, 100_000_000],
    ["0935", 10.4, 80_000_000],
    ["0940", 10.02, 40_000_000], // below vwap ~10.25, dd=3.8%
  ]);
  const exEarly = analyzeIntradayExhaustion(earlyWash, { preClose: 10.0, limitRatio: 10, prevAmt: 300_000_000 });
  const resEarly = evaluateHoldingExit({
    holding: { code: "603906", name: "龙蟠科技", mode: "relay" },
    quote: { preClose: 10.0, open: 10.2, close: 10.02, high: 10.4, low: 10.0, amount: exEarly.cumAmt, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true, prevAmt: 300_000_000 },
    session: { key: "early", label: "早盘黄金1小时" },
    intraday: exEarly,
  });
  assert.equal(resEarly.level, "orange");
  assert.ok(resEarly.reasons.some((r) => r.tag === "早盘"));

  const lateWeak = makeMinuteRows([
    ["0930", 10.2, 50_000_000],
    ["0935", 10.4, 50_000_000],
    ["1015", 10.02, 10_000_000],
    ["1016", 10.01, 10_000_000],
    ["1017", 10.00, 10_000_000], // 3 mins below vwap after 10:15, dd=4.0%
  ]);
  const exLate = analyzeIntradayExhaustion(lateWeak, { preClose: 10.0, limitRatio: 10, prevAmt: 300_000_000 });
  assert.equal(exLate.belowVwapStreakAfter1015, 3);
  const resLate = evaluateHoldingExit({
    holding: { code: "603906", name: "龙蟠科技", mode: "relay" },
    quote: { preClose: 10.0, open: 10.2, close: 10.0, high: 10.4, low: 10.0, amount: exLate.cumAmt, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true, prevAmt: 300_000_000 },
    session: { key: "early", label: "早盘黄金1小时" },
    intraday: exLate,
  });
  assert.equal(resLate.level, "red");
  assert.ok(resLate.reasons.some((r) => r.tag === "盘中" && r.text.includes("10:15")));
});

test("板块核心多头跳水 + 自身翻绿触发红色立即清仓", () => {
  const res = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 10.0, close: 9.75, high: 10.05, low: 9.7, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: false },
    peers: { topBulls: [{ code: "603169", name: "兰石重装", pct: -4.5 }], topBears: [] },
    session: { key: "early", label: "早盘黄金1小时" },
  });
  assert.equal(res.level, "red");
  assert.ok(res.reasons.some((r) => r.tag === "板块"));
});

test("封死涨停保持绿色持股格局；尾盘未封板（即使+6%）全部清仓", () => {
  const sealed = evaluateHoldingExit({
    holding: { code: "603169", name: "兰石重装", costPrice: 12.0, mode: "relay", stopLossPct: -5 },
    quote: { preClose: 10.0, open: 10.5, close: 11.0, high: 11.0, low: 10.4, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true },
    peers: { topBulls: [{ code: "002735", name: "王子新材", pct: -5.0 }], topBears: [] },
    session: { key: "late", label: "尾盘去留确认" },
  });
  assert.equal(sealed.level, "green");
  assert.equal(sealed.metrics.isLimitUpNow, true);

  const unsealedLate = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 10.1, close: 10.6, high: 10.7, low: 10.0, amount: 0, vol: 0 },
    history: { ma5: 9.4, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    session: { key: "late", label: "尾盘去留确认" },
  });
  assert.equal(unsealedLate.level, "red");
  assert.ok(unsealedLate.reasons.some((r) => r.tag === "尾盘" && r.text.includes("未封死涨停")));
});

test("趋势模式跌破10日线红色清仓；盘中破5日线橙色预警", () => {
  const breakMa10 = evaluateHoldingExit({
    holding: { code: "000837", name: "秦川机床", mode: "trend" },
    quote: { preClose: 10.0, open: 9.9, close: 9.4, high: 9.95, low: 9.35, amount: 0, vol: 0 },
    history: { ma5: 9.8, ma10: 9.6, prevLow: 9.7, prevWasLimitUp: false },
    session: { key: "midday", label: "盘中持续监控" },
  });
  assert.equal(breakMa10.level, "red");

  const breakMa5 = evaluateHoldingExit({
    holding: { code: "000837", name: "秦川机床", mode: "trend" },
    quote: { preClose: 10.0, open: 9.9, close: 9.7, high: 9.95, low: 9.65, amount: 0, vol: 0 },
    history: { ma5: 9.8, ma10: 9.2, prevLow: 9.5, prevWasLimitUp: false },
    session: { key: "midday", label: "盘中持续监控" },
  });
  assert.equal(breakMa5.level, "orange");
});
