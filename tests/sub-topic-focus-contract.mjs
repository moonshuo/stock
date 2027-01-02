import test from "node:test";
import assert from "node:assert/strict";
import {
  extractDynamicEventPools,
  getCandidateSubPools,
  selectFocusedPoolForCandidate,
  selectRelativeBears,
} from "../lib/sub-topic-focus.js";
import { scoreBuyCandidate } from "../lib/first-board-buy-score.js";

test("selectRelativeBears 综合低涨幅与冲高回落按至少3只/前15%选出最弱后排，剔除ST与自身", () => {
  const watchMetricsByCode = new Map([
    ["000001", { code: "000001", name: "候选自身", pct: 9.98, openPct: 1, drawdownFromHigh: 0, upperShadowPct: 0 }],
    ["000002", { code: "000002", name: "*ST退市", pct: -5.0, openPct: 0, drawdownFromHigh: 5, upperShadowPct: 3 }],
    ["000003", { code: "000003", name: "强势涨停", pct: 10.0, openPct: 2, drawdownFromHigh: 0, upperShadowPct: 0 }],
    ["000004", { code: "000004", name: "最弱滞涨", pct: 2.0, openPct: 3, drawdownFromHigh: 1, upperShadowPct: 1 }],
    ["000005", { code: "000005", name: "冲高大回落", pct: 3.0, openPct: 6, drawdownFromHigh: 6.5, upperShadowPct: 4.5 }],
    ["000006", { code: "000006", name: "小幅跟涨", pct: 4.0, openPct: 3, drawdownFromHigh: 2, upperShadowPct: 1.5 }],
    ["000007", { code: "000007", name: "稳定中军", pct: 6.5, openPct: 2, drawdownFromHigh: 0.5, upperShadowPct: 0.2 }],
  ]);

  const relBears = selectRelativeBears(
    ["000001", "000002", "000003", "000004", "000005", "000006", "000007"],
    watchMetricsByCode,
    { excludeCode: "000001", minCount: 3 },
  );
  assert.equal(relBears.length, 3);
  assert.equal(relBears.some((b) => b.code === "000001" || b.code === "000002"), false);
  assert.equal(relBears[0].code, "000005");
  assert.equal(relBears[0].isRelativeBear, true);

  const scored = scoreBuyCandidate({
    candidate: { code: "000001", name: "候选自身", totalScore: 85, grade: "A" },
    tQuote: { open: 10.1, preClose: 10, close: 11, high: 11, low: 10, openPct: 1.0, pct: 10 },
    unionBulls: [],
    unionBears: [],
    relativeBears: relBears,
    peerQuotesMap: new Map([
      ["000005", { openPct: 0.5, limitRatio: 10 }],
      ["000004", { openPct: 0.2, limitRatio: 10 }],
      ["000006", { openPct: 0.0, limitRatio: 10 }],
    ]),
  });
  assert.equal(scored.dimensions.bearRecovery.noBearConsistency, false);
  assert.equal(scored.dimensions.bearRecovery.usingRelativeBears, true);
  assert.ok(scored.dimensions.bearRecovery.score >= 16 && scored.dimensions.bearRecovery.score <= 22);
  assert.equal(scored.penalties.some((p) => p.key === "core_bear_nuke"), false);

  // 25 个有效同伴：按前 15% 取 ceil(25*0.15) = 4 只（大于 3），且 scoreBuyCandidate 不截断
  const bigMap = new Map();
  const bigCodes = [];
  for (let i = 1; i <= 25; i += 1) {
    const c = String(600000 + i);
    bigCodes.push(c);
    bigMap.set(c, { code: c, name: `股${i}`, pct: i * 0.2, openPct: 1, drawdownFromHigh: 0, upperShadowPct: 0 });
  }
  const bigRel = selectRelativeBears(bigCodes, bigMap, { minCount: 3, ratio: 0.15 });
  assert.equal(bigRel.length, 4);
  const bigScored = scoreBuyCandidate({
    candidate: { code: "000001", name: "候选自身", totalScore: 85, grade: "A" },
    tQuote: { open: 10.1, preClose: 10, close: 11, high: 11, low: 10, openPct: 1.0, pct: 10 },
    unionBulls: [],
    unionBears: [],
    relativeBears: bigRel,
    peerQuotesMap: new Map(bigRel.map((b) => [b.code, { openPct: 0.0, limitRatio: 10 }])),
  });
  assert.equal(bigScored.sectorSnapshot.selectedBearCount, 4);
});

test("extractDynamicEventPools：>=3只建池、<3只忽略、严格零未来泄漏", () => {
  const historyStore = {
    byDate: {
      "2026-12-09": {
        "600797": { name: "浙大网新", reason: "DeepSeek拟IPO+算力" },
        "002432": { name: "九安医疗", reason: "DeepSeek拟IPO+AI医疗" },
      },
      "2026-12-10": {
        "300766": { name: "每日互动", reason: "DeepSeek拟IPO+数据要素" },
        "000001": { name: "两只热词A", reason: "冷门词X+国企改革" },
        "000002": { name: "两只热词B", reason: "冷门词X+业绩预增" },
      },
      "2026-12-11": {
        "600126": { name: "杭钢股份", reason: "未来词Y+算力" },
        "600127": { name: "未来词B", reason: "未来词Y+算力" },
        "600128": { name: "未来词C", reason: "未来词Y+算力" },
      },
    },
  };
  const tradingDays = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
  const pools = extractDynamicEventPools({
    historyStore,
    tradingDays,
    asOfDate: "2026-12-10",
    conceptRegistry: { concepts: {} },
    minStocks: 3,
    lookbackDays: 5,
  });

  const labels = [...pools.values()].map((p) => p.label);
  assert.ok(labels.includes("DeepSeek拟IPO"));
  assert.equal(labels.includes("冷门词X"), false, "<3只不应建池");
  assert.equal(labels.includes("未来词Y"), false, "未来日期绝对不可见");
});

test("getCandidateSubPools：严格遵循 [3, 100] 股边界与泛概念屏蔽", () => {
  const conceptRegistry = {
    concepts: {
      太小概念: { highRelCodes: ["000001", "000002"] },
      光刻胶: { highRelCodes: ["000001", "603928", "300054"] },
      华为概念: { highRelCodes: ["000001", "000002", "000003", "000004"] },
      太大概念: { highRelCodes: Array.from({ length: 105 }, (_, i) => String(i + 1).padStart(6, "0")) },
    },
  };
  const subPools = getCandidateSubPools("000001", { conceptRegistry });
  assert.deepEqual(subPools.map((p) => p.label), ["光刻胶"]);
});

test("selectFocusedPoolForCandidate：支持昨日涨停密度聚焦与今日9:25竞价热度聚焦", () => {
  const basePool = {
    code: "600797",
    groups: [{ key: "topic:算力", type: "topic", label: "算力", weight: 1, tier: "speculative" }],
    codes: ["600797", "000001", "000002", "000003"],
    codeToMatchedGroups: new Map(),
  };

  const dsSubPool = {
    key: "sub_concept:DeepSeek概念股",
    type: "sub_concept",
    label: "DeepSeek概念股",
    codes: ["600797", "300766", "002432", "600126"],
  };
  const cloudSubPool = {
    key: "sub_concept:云计算",
    type: "sub_concept",
    label: "云计算",
    codes: ["600797", "000034", "000158", "000938"],
  };
  const watchMetrics = new Map([
    ["300766", { code: "300766", name: "每日互动", isLimitUp: false }],
    ["002432", { code: "002432", name: "九安医疗", isLimitUp: false }],
    ["600126", { code: "600126", name: "杭钢股份", isLimitUp: false }],
    ["000034", { code: "000034", name: "神州数码", isLimitUp: false }],
    ["000158", { code: "000158", name: "常山北明", isLimitUp: false }],
    ["000938", { code: "000938", name: "紫光股份", isLimitUp: false }],
  ]);
  const peerQuotes = new Map([
    ["300766", { openPct: 8.5 }],
    ["002432", { openPct: 6.2 }],
    ["600126", { openPct: 5.0 }],
    ["000034", { openPct: -1.0 }],
    ["000158", { openPct: 0.2 }],
    ["000938", { openPct: -0.5 }],
  ]);

  const focusedAuction = selectFocusedPoolForCandidate({
    code: "600797",
    basePool,
    subPools: [dsSubPool, cloudSubPool],
    watchMetricsByCode: watchMetrics,
    peerQuotesMap: peerQuotes,
  });
  assert.equal(focusedAuction.focused, true);
  assert.equal(focusedAuction.label, "DeepSeek概念股");

  const prPool = { key: "sub_concept:光刻胶", type: "sub_concept", label: "光刻胶", codes: ["603928", "300054", "603078", "600667"] };
  const focusedDensity = selectFocusedPoolForCandidate({
    code: "603928",
    basePool,
    subPools: [prPool],
    watchMetricsByCode: new Map([
      ["300054", { code: "300054", name: "鼎龙股份", isLimitUp: true }],
      ["603078", { code: "603078", name: "江化微", isLimitUp: true }],
      ["600667", { code: "600667", name: "太极实业", isLimitUp: false }],
    ]),
    peerQuotesMap: new Map(),
  });
  assert.equal(focusedDensity.focused, true);
  assert.equal(focusedDensity.label, "光刻胶");

  const fallback = selectFocusedPoolForCandidate({
    code: "600797",
    basePool,
    subPools: [cloudSubPool],
    watchMetricsByCode: watchMetrics,
    peerQuotesMap: peerQuotes,
  });
  assert.equal(fallback.focused, false);
  assert.equal(fallback.mode, "base");
});
