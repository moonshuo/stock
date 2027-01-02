import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDailyActiveThemePools,
  detectMorningBurstThemes,
  induceDailyActiveThemesByRule,
  matchCandidateToActiveTheme,
} from "../lib/market-active-themes.js";
import { RELATIVE_BEAR_MAX_SCORE, scoreBuyCandidate } from "../lib/first-board-buy-score.js";

test("induceDailyActiveThemesByRule：提取精细主线，拒绝<3只独苗、未来日期与宽泛大筐", () => {
  const historyStore = {
    byDate: {
      "2026-12-16": {
        "002268": { name: "电科网安", reason: "网络安全+云计算" },
        "600850": { name: "电科数字", reason: "网络安全+大数据" },
      },
      "2026-12-17": {
        "002368": { name: "太极股份", reason: "网络安全+数据安全" },
        "000001": { name: "独苗A", reason: "冷门词Z+国企改革" },
        "000002": { name: "独苗B", reason: "冷门词Z+业绩预增" },
      },
      "2026-12-18": {
        "600001": { name: "未来A", reason: "未来词F+算力" },
        "600002": { name: "未来B", reason: "未来词F+算力" },
        "600003": { name: "未来C", reason: "未来词F+算力" },
      },
    },
  };
  const themes = induceDailyActiveThemesByRule({
    historyStore,
    tradingDays: ["2026-12-16", "2026-12-17", "2026-12-18"],
    asOfDate: "2026-12-17",
    conceptRegistry: {
      concepts: {
        网络安全: { highRelCodes: ["002368", "002268", "600850"] },
        云计算: { highRelCodes: ["002368", "600797", "000034"] },
      },
    },
  });
  const names = themes.map((t) => t.name);
  assert.ok(names.includes("网络安全"));
  assert.equal(names.includes("云计算"), false);
  assert.equal(names.includes("大数据"), false);
  assert.equal(names.includes("冷门词Z"), false);
  assert.equal(names.includes("未来词F"), false);
});

test("detectMorningBurstThemes：>=3只>=+5%且>=1只>=+7%触发突发；3只+3.1%绝不误触发", () => {
  const conceptRegistry = {
    concepts: {
      DeepSeek概念股: { highRelCodes: ["600797", "300766", "002432", "600126"] },
      光刻胶: { highRelCodes: ["603928", "300054", "603078", "600667"] },
      云计算: { highRelCodes: ["000977", "601138", "688229"] },
    },
  };
  const peerQuotesMap = new Map([
    ["600797", { openPct: 5.5 }],
    ["300766", { openPct: 8.2 }],
    ["002432", { openPct: 6.1 }],
    ["603928", { openPct: 3.1 }],
    ["300054", { openPct: 3.2 }],
    ["603078", { openPct: 3.0 }],
    ["000977", { openPct: 9.0 }],
    ["601138", { openPct: 8.5 }],
    ["688229", { openPct: 7.5 }],
  ]);

  const bursts = detectMorningBurstThemes({ peerQuotesMap, conceptRegistry });
  assert.deepEqual(bursts.map((b) => b.name), ["DeepSeek概念股"]);
});

test("matchCandidateToActiveTheme：早盘突发 > 昨日直接触发 > 成员 > 非主线", () => {
  const activeThemes = buildDailyActiveThemePools({
    dailyThemes: [
      { id: "t1:网络安全", name: "网络安全", tier: "mainline", triggeredCodes: ["002368", "002268"], yesterdayCodes: ["002368"], conceptNames: ["网络安全"] },
      { id: "t1:光刻胶", name: "光刻胶", tier: "branch", triggeredCodes: ["603928"], yesterdayCodes: ["603928"], conceptNames: ["光刻胶"] },
    ],
    morningBursts: [
      { id: "burst:DeepSeek", name: "DeepSeek", tier: "burst", pioneerCodes: ["600797", "300766"], memberCodes: ["600797", "300766", "002432"] },
    ],
    conceptRegistry: {
      concepts: {
        网络安全: { highRelCodes: ["002368", "002268", "002212"] },
        光刻胶: { highRelCodes: ["603928", "300054", "603078"] },
      },
    },
  });
  const basePool = { code: "999999", groups: [], codes: ["999999"], codeToMatchedGroups: new Map() };

  assert.equal(matchCandidateToActiveTheme("600797", activeThemes, basePool).theme.name, "DeepSeek");
  assert.equal(matchCandidateToActiveTheme("002368", activeThemes, basePool).theme.name, "网络安全");
  assert.equal(matchCandidateToActiveTheme("002212", activeThemes, basePool).matchReason, "concept_member");
  const miss = matchCandidateToActiveTheme("999999", activeThemes, basePool);
  assert.equal(miss.matched, false);
  assert.equal(miss.isNonMainline, true);
});

test("scoreBuyCandidate v2.0：相对空头封顶 22/30，非主线股严格封顶 B 级不进 S/A", () => {
  const candidate = { code: "000001", name: "非主线强股", totalScore: 95, grade: "A" };
  const relScored = scoreBuyCandidate({
    candidate,
    tQuote: { open: 9.75, preClose: 10, close: 11, high: 11, low: 9.7, openPct: -2.5, pct: 10 },
    unionBulls: [{ code: "000002", name: "多1", totalScore: 85, metrics: { limitRatio: 10 } }],
    unionBears: [],
    relativeBears: [
      { code: "000003", name: "后排1", isRelativeBear: true, totalScore: 50, metrics: { limitRatio: 10 } },
      { code: "000004", name: "后排2", isRelativeBear: true, totalScore: 50, metrics: { limitRatio: 10 } },
      { code: "000005", name: "后排3", isRelativeBear: true, totalScore: 50, metrics: { limitRatio: 10 } },
    ],
    peerQuotesMap: new Map([
      ["000002", { openPct: 6.0, limitRatio: 10 }],
      ["000003", { openPct: 5.0, limitRatio: 10 }],
      ["000004", { openPct: 5.0, limitRatio: 10 }],
      ["000005", { openPct: 5.0, limitRatio: 10 }],
    ]),
    focusMeta: { focused: true, isNonMainline: false, mode: "mainline", label: "网络安全" },
  });
  assert.equal(relScored.dimensions.bearRecovery.score, RELATIVE_BEAR_MAX_SCORE);
  assert.equal(relScored.dimensions.bearRecovery.score, 22);

  // 非主线股：即使总分 >= 80 也必须封顶在 B 级
  const nonMainScored = scoreBuyCandidate({
    candidate,
    tQuote: { open: 9.75, preClose: 10, close: 11, high: 11, low: 9.7, openPct: -2.5, pct: 10 },
    unionBulls: [{ code: "000002", name: "多1", totalScore: 85, metrics: { limitRatio: 10 } }],
    unionBears: [{ code: "000009", name: "真大空", totalScore: 88, metrics: { limitRatio: 10 } }],
    peerQuotesMap: new Map([
      ["000002", { openPct: 6.0, limitRatio: 10 }],
      ["000009", { openPct: 4.0, limitRatio: 10 }],
    ]),
    focusMeta: { focused: false, isNonMainline: true, mode: "non_mainline", label: null },
  });
  assert.ok(nonMainScored.totalScore >= 80);
  assert.equal(nonMainScored.isNonMainline, true);
  assert.equal(nonMainScored.grade, "B");
  assert.equal(nonMainScored.gradeLabel, "非主线观察");
  assert.ok(nonMainScored.penalties.some((p) => p.key === "non_mainline"));
});
