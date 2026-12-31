import test from "node:test";
import assert from "node:assert/strict";
import { scoreIntradayCandidate } from "../lib/first-board-intraday-score.js";
import { estimateCumulativeAmount } from "../lib/first-board-intraday-service.js";

test("盘中涨幅门槛放宽至 5% 且封死涨停不提示追板", () => {
  const candidate = { code: "603906", name: "龙蟠科技", totalScore: 80, grade: "A", watchAmountYi: 10 };
  const ok = scoreIntradayCandidate({
    candidate,
    liveQuote: { open: 10, preClose: 10, close: 10.5, high: 10.55, low: 9.9, openPct: 0, pct: 5.0, amount: 4e8 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(ok.eligible, true);

  const over = scoreIntradayCandidate({
    candidate,
    liveQuote: { open: 10, preClose: 10, close: 10.53, high: 10.58, low: 9.9, openPct: 0, pct: 5.3, amount: 4e8 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(over.eligible, false);
  assert.equal(over.grade, "SKIP");
  assert.match(over.filterReason, /> 5%/);

  const sealed = scoreIntradayCandidate({
    candidate,
    liveQuote: { open: 10, preClose: 10, close: 11, high: 11, low: 10, openPct: 0, pct: 10, amount: 6e8 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(sealed.eligible, false);
  assert.match(sealed.filterReason, /涨停/);
});

test("空头盘中拉升修复触发新信号，且严格剔除 ST 标杆", () => {
  const candidate = { code: "603906", name: "龙蟠科技", totalScore: 82, grade: "A", watchAmountYi: 10 };
  const bears = [
    { code: "600135", name: "乐凯胶片", totalScore: 65, metrics: { limitRatio: 10 } },
    { code: "002501", name: "*ST利源", totalScore: 70, metrics: { limitRatio: 5 } },
  ];
  const bulls = [
    { code: "600241", name: "时代万恒", totalScore: 74, metrics: { limitRatio: 10 } },
    { code: "002547", name: "*ST春兴", totalScore: 80, metrics: { limitRatio: 5 } },
  ];
  const peerQuotes = new Map([
    ["600135", { openPct: -5.4, pct: 0.8, close: 10.08, preClose: 10, limitRatio: 10 }],
    ["002501", { openPct: -10, pct: -10, close: 9, preClose: 10, limitRatio: 5 }],
    ["600241", { openPct: 2.0, pct: 10, close: 11, preClose: 10, limitRatio: 10 }],
    ["002547", { openPct: 5, pct: 5, close: 10.5, preClose: 10, limitRatio: 5 }],
  ]);

  const res = scoreIntradayCandidate({
    candidate,
    liveQuote: { open: 10.05, preClose: 10, close: 10.22, high: 10.25, low: 9.95, openPct: 0.5, pct: 2.2, amount: 4.5e8 },
    unionBulls: bulls,
    unionBears: bears,
    peerQuotesMap: peerQuotes,
    baselineItem: { totalScore: 64, grade: "B" },
    tradingMinutesElapsed: 45,
  });

  assert.equal(res.sectorSnapshot.topBears.some((p) => p.name.includes("ST")), false);
  assert.equal(res.sectorSnapshot.topBulls.some((p) => p.name.includes("ST")), false);
  assert.ok(res.dimensions.bearRecovery.score >= 25, `空头修复分偏低: ${res.dimensions.bearRecovery.score}`);
  assert.equal(res.dimensions.bullResonance.limitUpCount, 1);
  assert.equal(res.isNewSignal, true);
  assert.ok(res.deltaFromOpen >= 8);
  assert.match(res.signalSummary, /乐凯胶片/);
  assert.match(res.signalSummary, /时代万恒封板/);
});

test("盘中冲高回落 >= 3.5% 触发风控扣分并禁止评为 S/A", () => {
  const candidate = { code: "603026", name: "石大胜华", totalScore: 90, grade: "A", watchAmountYi: 10 };
  const res = scoreIntradayCandidate({
    candidate,
    liveQuote: { open: 10.1, preClose: 10, close: 10.2, high: 10.65, low: 10.0, openPct: 1.0, pct: 2.0, amount: 5e8 },
    unionBulls: [{ code: "600241", name: "时代万恒", totalScore: 74, metrics: { limitRatio: 10 } }],
    unionBears: [{ code: "600135", name: "乐凯胶片", totalScore: 62, metrics: { limitRatio: 10 } }],
    peerQuotesMap: new Map([
      ["600241", { openPct: 4, pct: 10, close: 11, preClose: 10, limitRatio: 10 }],
      ["600135", { openPct: -2, pct: 2, close: 10.2, preClose: 10, limitRatio: 10 }],
    ]),
    baselineItem: { totalScore: 60, grade: "B" },
  });
  assert.ok(res.penalties.some((p) => p.key === "intraday_upper_shadow"));
  assert.equal(res.hasHardRisk, true);
  assert.notEqual(res.grade, "S");
  assert.notEqual(res.grade, "A");
  assert.equal(res.isNewSignal, false);
});

test("观察底子分 watchBaseScore 与开盘竞价买入评分口径一致", () => {
  const res = scoreIntradayCandidate({
    candidate: { code: "000837", name: "秦川机床", totalScore: 67, grade: "B", watchAmountYi: 8 },
    liveQuote: { open: 9.74, preClose: 10, close: 10.397, high: 10.42, low: 9.7, openPct: -2.6, pct: 3.97, amount: 4e8 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(res.eligible, true);
  assert.equal(res.dimensions.watchBase.score, 13);
});

test("estimateCumulativeAmount 优先 amount、其次按全天成交额分摊免疫股/手差异、兜底典型价", () => {
  // 1) 优先 direct amount
  assert.equal(
    estimateCumulativeAmount({
      barsUpTo: [{ open: 10, high: 11, low: 9, close: 10.5, volume: 100, amount: 12345 }],
      totalBarVol: 500,
      dailyAmt: 999999,
      source: "eastmoney",
    }),
    12345,
  );
  // 2) 新浪(股)与腾讯(手)同一比例下分摊结果一致
  const sinaAmt = estimateCumulativeAmount({
    barsUpTo: [{ volume: 250000 }],
    totalBarVol: 1000000,
    dailyAmt: 40000000,
    source: "sina",
  });
  const qqAmt = estimateCumulativeAmount({
    barsUpTo: [{ volume: 2500 }],
    totalBarVol: 10000,
    dailyAmt: 40000000,
    source: "tencent_proxy",
  });
  assert.equal(sinaAmt, 10000000);
  assert.equal(qqAmt, 10000000);
  // 3) 兜底典型价 (H+L+C)/3 * vol * 单位系数
  assert.equal(
    estimateCumulativeAmount({
      barsUpTo: [{ high: 12, low: 9, close: 9, volume: 1000 }],
      totalBarVol: 0,
      dailyAmt: 0,
      source: "sina",
    }),
    10000,
  );
  assert.equal(
    estimateCumulativeAmount({
      barsUpTo: [{ high: 12, low: 9, close: 9, volume: 10 }],
      totalBarVol: 0,
      dailyAmt: 0,
      source: "tencent_proxy",
    }),
    10000,
  );
});
