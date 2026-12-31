import test from "node:test";
import assert from "node:assert/strict";
import {
  scoreBuyCandidate,
  selectTopPercent,
  summarizeBacktestBuckets,
} from "../lib/first-board-buy-score.js";

test("selectTopPercent 正确按 30% 截取且保留至少 1 只", () => {
  assert.deepEqual(selectTopPercent([], 0.3), []);
  assert.equal(selectTopPercent([1], 0.3).length, 1);
  assert.equal(selectTopPercent([1, 2, 3], 0.3).length, 1);
  assert.equal(selectTopPercent([1, 2, 3, 4], 0.3).length, 2);
  assert.deepEqual(selectTopPercent([10, 9, 8, 7, 6, 5, 4, 3, 2, 1], 0.3), [10, 9, 8]);
});

test("昨日无空头（强一致）仅得 6/30 分，显著低于昨日大空头弱转强", () => {
  const candidate = { code: "603103", name: "横店影视", totalScore: 90, grade: "A", metrics: { circMvYi: 120 } };
  const tQuote = { open: 10.3, preClose: 10, close: 11, high: 11, low: 10.1, openPct: 3.0, pct: 10 };
  const bulls = [{ code: "000839", name: "国安股份", totalScore: 80, tier: "核心多头", metrics: { pct: 10, limitRatio: 10 } }];
  const peerQuotes = new Map([["000839", { openPct: 6.0, pct: 10, limitRatio: 10 }]]);

  const noBearRes = scoreBuyCandidate({
    candidate,
    tQuote,
    unionBulls: bulls,
    unionBears: [],
    peerQuotesMap: peerQuotes,
  });
  assert.equal(noBearRes.dimensions.bearRecovery.score, 6);
  assert.equal(noBearRes.dimensions.bearRecovery.noBearConsistency, true);

  const bears = [{ code: "002212", name: "天融信", totalScore: 87, tier: "核心空头", metrics: { pct: 1.76, limitRatio: 10 } }];
  peerQuotes.set("002212", { openPct: 2.5, pct: 10, limitRatio: 10 });
  const recoveryRes = scoreBuyCandidate({
    candidate,
    tQuote,
    unionBulls: bulls,
    unionBears: bears,
    peerQuotesMap: peerQuotes,
  });
  assert.ok(recoveryRes.dimensions.bearRecovery.score >= 28);
  assert.ok(recoveryRes.totalScore >= 80 && recoveryRes.grade === "S");
  assert.ok(recoveryRes.totalScore > noBearRes.totalScore + 15);
});

test("竞价高开 > 3.5% 或一字涨停严格不参与可买榜，但保留回测对照数据", () => {
  const candidate = { code: "600654", name: "中安科", totalScore: 95, grade: "A" };
  const atLimit = scoreBuyCandidate({
    candidate,
    tQuote: { open: 10.35, preClose: 10, close: 11, high: 11, low: 10.2, openPct: 3.5, pct: 10 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(atLimit.eligible, true);

  const highOpen = scoreBuyCandidate({
    candidate,
    tQuote: { open: 10.38, preClose: 10, close: 11, high: 11, low: 10.3, openPct: 3.8, pct: 10 },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(highOpen.eligible, false);
  assert.equal(highOpen.grade, "SKIP");
  assert.match(highOpen.filterReason, /> 3\.5%/);
  assert.equal(highOpen.outcome?.promotedTo2Board, true);

  const oneWord = scoreBuyCandidate({
    candidate,
    tQuote: { open: 11, preClose: 10, close: 11, high: 11, low: 11, openPct: 10, pct: 10, isOneWordUp: true },
    unionBulls: [],
    unionBears: [],
    peerQuotesMap: new Map(),
  });
  assert.equal(oneWord.eligible, false);
  assert.match(oneWord.filterReason, /一字/);
});

test("核心空头继续核按钮或自身大低开触发风控扣分并禁止评为 S/A", () => {
  const candidate = { code: "600100", name: "测试股", totalScore: 90, grade: "A" };
  const bearNuke = scoreBuyCandidate({
    candidate,
    tQuote: { open: 10.3, preClose: 10, close: 9.8, high: 10.5, low: 9.7, openPct: 3.0, pct: -2 },
    unionBulls: [{ code: "000001", name: "多1", totalScore: 80, metrics: { limitRatio: 10 } }],
    unionBears: [{ code: "002212", name: "天融信", totalScore: 88, metrics: { limitRatio: 10 } }],
    peerQuotesMap: new Map([
      ["000001", { openPct: 3.0, limitRatio: 10 }],
      ["002212", { openPct: -8.0, limitRatio: 10 }],
    ]),
  });
  assert.ok(bearNuke.penalties.some((p) => p.key === "core_bear_nuke"));
  assert.notEqual(bearNuke.grade, "S");
  assert.notEqual(bearNuke.grade, "A");
});

test("summarizeBacktestBuckets 正确统计晋级率与盈亏", () => {
  const buckets = summarizeBacktestBuckets([
    { eligible: true, grade: "S", openPct: 3, outcome: { promotedTo2Board: true, openToClosePct: 6.8, hasT1: true, nextOpenPnlPct: 10, nextHighPnlPct: 15, nextClosePnlPct: 8 } },
    { eligible: true, grade: "A", openPct: 2, outcome: { promotedTo2Board: false, openToClosePct: -2.0, hasT1: true, nextOpenPnlPct: -4, nextHighPnlPct: 1, nextClosePnlPct: -5 } },
    { eligible: false, grade: "SKIP", openPct: 7, outcome: { promotedTo2Board: true, openToClosePct: 2.8, hasT1: false } },
  ]);
  const sa = buckets.find((b) => b.key === "SA");
  assert.equal(sa.count, 2);
  assert.equal(sa.promoteRate, 50);
  assert.equal(sa.avgOpenToClosePct, 2.4);
  assert.equal(sa.avgNextOpenPnlPct, 3);
  const skip = buckets.find((b) => b.key === "SKIP");
  assert.equal(skip.count, 1);
  assert.equal(skip.promoteRate, 100);
});

test("scoreBuyCandidate 防御性剔除 ST 标杆", () => {
  const candidate = { code: "603876", name: "鼎胜新材", totalScore: 71, grade: "B" };
  const res = scoreBuyCandidate({
    candidate,
    tQuote: { open: 10.18, preClose: 10, close: 10.2, high: 10.4, low: 10.0, openPct: 1.8, pct: 2.0 },
    unionBulls: [{ code: "002547", name: "*ST春兴", totalScore: 80, metrics: { limitRatio: 10 } }],
    unionBears: [
      { code: "600135", name: "乐凯胶片", totalScore: 62, metrics: { limitRatio: 10 } },
      { code: "002501", name: "*ST利源", totalScore: 55, metrics: { limitRatio: 10 } },
    ],
    peerQuotesMap: new Map([
      ["600135", { openPct: -5.41, limitRatio: 10 }],
      ["002501", { openPct: -10.0, limitRatio: 10 }],
      ["002547", { openPct: 5.0, limitRatio: 10 }],
    ]),
  });
  assert.equal(res.sectorSnapshot.topBears.some((p) => p.name.includes("ST")), false);
  assert.equal(res.sectorSnapshot.topBulls.some((p) => p.name.includes("ST")), false);
  assert.equal(res.dimensions.bearRecovery.score, 11);
});

test("空头弱转强竞价分采用连续线性递增（-5.41% 不再断崖归零）", () => {
  const candidate = { code: "603906", name: "龙蟠科技", totalScore: 80, grade: "A" };
  const tQuote = { open: 10.19, preClose: 10, close: 10.3, high: 10.4, low: 10.0, openPct: 1.9, pct: 3.0 };
  const scoreAt = (openPct) =>
    scoreBuyCandidate({
      candidate,
      tQuote,
      unionBulls: [],
      unionBears: [{ code: "600135", name: "乐凯胶片", totalScore: 62, metrics: { limitRatio: 10 } }],
      peerQuotesMap: new Map([["600135", { openPct, limitRatio: 10 }]]),
    }).dimensions.bearRecovery.score;

  const s10 = scoreAt(-10);
  const s541 = scoreAt(-5.41);
  const s3 = scoreAt(-3);
  const s0 = scoreAt(0);
  const s25 = scoreAt(2.5);
  const s35 = scoreAt(3.5);
  assert.equal(s10, 0);
  assert.equal(s541, 11);
  assert.ok(s10 < s541 && s541 < s3 && s3 < s0 && s0 < s25 && s25 < s35,
    `期望严格递增: ${s10} < ${s541} < ${s3} < ${s0} < ${s25} < ${s35}`);
});
