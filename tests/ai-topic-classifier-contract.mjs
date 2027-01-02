import test from "node:test";
import assert from "node:assert/strict";
import {
  applyClassificationToTopics,
  classifyQuotaError,
  fallbackRuleClassify,
  filterGenericReasonTags,
  buildPointInTimeConceptRegistry,
  buildPointInTimeTopics,
  stripLifecycleMembersFromTopics,
  extractStockTopicsFromTree,
  pruneExpiredTransientMembers,
  reconcileTransientOnNewSignal,
} from "../lib/ai-topic-classifier.js";
import { validateTopics } from "../app/lib/topicTree.js";
import {
  buildUnifiedSectorIndex,
  extractStockMetrics,
  scorePoolBullBear,
} from "../lib/sector-bull-bear.js";

test("filterGenericReasonTags 过滤泛标签并保留核心题材词", () => {
  const res = filterGenericReasonTags("业绩增长+国企改革+可控核聚变+超跌修复+薄膜电容+回购");
  assert.deepEqual(res, ["可控核聚变", "薄膜电容"]);
});

test("规则同义回退支持将锂电池归入电池并创建子分组", () => {
  const res = fallbackRuleClassify({
    reasonType: "业绩预增+固态电池+出口",
    existingRootTopics: ["电池", "人形机器人", "可控核聚变"],
    qqConcepts: ["固态电池", "锂电池概念"],
  });
  assert.equal(res.rootTopic, "电池");
  assert.equal(res.subGroup, "固态电池");
});

test("applyClassificationToTopics 支持归入已有根题材子分组及新建根题材并通过 validateTopics", () => {
  const now = new Date().toISOString();
  const topicsData = {
    version: 1,
    revision: "rev-1",
    topics: [
      { id: "t-battery", title: "电池", node_type: "text", stock_code: null, notes: [], children: [], style: {}, collapsed: false, created_at: now, updated_at: now },
      { id: "t-unclass", title: "未分类题材库", node_type: "text", stock_code: null, notes: [], children: [
        { id: "s-002235", title: "安妮股份", node_type: "stock", stock_code: "002235", notes: [], children: [], style: {}, collapsed: false, created_at: now, updated_at: now },
      ], style: {}, collapsed: false, created_at: now, updated_at: now },
    ],
  };

  const r1 = applyClassificationToTopics(
    topicsData,
    { code: "300001", name: "测试电池股", rootTopic: "电池", subGroup: "固态电池" },
    { code: "300001", name: "测试电池股" },
  );
  assert.equal(r1.changed, true);
  assert.equal(r1.createdRoot, false);
  assert.equal(r1.createdSubGroup, true);

  const r2 = applyClassificationToTopics(
    topicsData,
    { code: "002235", name: "安妮股份", rootTopic: "网络安全", subGroup: null },
    { code: "002235", name: "安妮股份" },
  );
  assert.equal(r2.createdRoot, true);
  assert.equal(r2.removedFromUnclassified, true);

  // 严格通过树结构校验
  validateTopics(topicsData);
  const battery = topicsData.topics.find((t) => t.title === "电池");
  assert.equal(battery.children[0].title, "固态电池");
  assert.equal(battery.children[0].children[0].stock_code, "300001");
  const unclass = topicsData.topics.find((t) => t.title === "未分类题材库");
  assert.equal(unclass.children.length, 0);
});

test("方案A并集池：已归类题材股只看题材池，未归类股回退高关联主业(>=0.8, ×0.78)", () => {
  const topicsData = {
    topics: [
      { title: "可控核聚变", children: [{ node_type: "stock", stock_code: "002735", stock_name: "王子新材" }] },
    ],
  };
  const sectorMapData = {
    stocks: [
      {
        code: "002735",
        name: "王子新材",
        classifications: [
          { primary_sector: "消费", secondary_sector: "包装材料", relevance_score: 1.0 },
          { primary_sector: "电子元器件", secondary_sector: "电子功能件", relevance_score: 0.6 },
          { primary_sector: "军工装备", secondary_sector: "军工电子", relevance_score: 0.4 },
        ],
      },
      {
        code: "600444",
        name: "国机通用",
        classifications: [
          { primary_sector: "机械", secondary_sector: "流体机械", relevance_score: 1.0 },
        ],
      },
      {
        code: "002001",
        name: "包装龙头",
        classifications: [
          { primary_sector: "消费", secondary_sector: "包装材料", relevance_score: 1.0 },
        ],
      },
    ],
  };
  const conceptRegistry = {
    concepts: {
      可控核聚变: { id: "02GN2286", name: "可控核聚变", codes: ["002735", "600444"] },
    },
    topicConceptLinks: {
      可控核聚变: ["可控核聚变"],
    },
  };

  const index = buildUnifiedSectorIndex(topicsData, sectorMapData, conceptRegistry);
  // 1) 已归类题材股：仅看题材池，不混入静态主业或低关联副业
  const topicPool = index.getStockUnionPool("002735");
  const topicLabels = topicPool.groups.map((g) => g.label);
  assert.deepEqual(topicLabels, ["可控核聚变"]);
  assert.equal(topicPool.codes.includes("600444"), true);
  assert.equal(topicPool.codes.includes("002001"), false, "已归类题材股不应再混入静态产业成员");

  // 2) 未归类股：回退高关联静态主业(>=0.8, 权重0.78)并剔除低关联副业(<0.8)
  const sectorMapUnclassified = {
    stocks: [
      ...sectorMapData.stocks,
      {
        code: "002002",
        name: "未归类包装",
        classifications: [
          { primary_sector: "消费", secondary_sector: "包装材料", relevance_score: 1.0 },
          { primary_sector: "电子元器件", secondary_sector: "电子功能件", relevance_score: 0.6 },
        ],
      },
    ],
  };
  const index2 = buildUnifiedSectorIndex(topicsData, sectorMapUnclassified, conceptRegistry);
  const indPool = index2.getStockUnionPool("002002");
  const indLabels = indPool.groups.map((g) => g.label);
  assert.deepEqual(indLabels, ["消费/包装材料"]);
  assert.equal(indLabels.includes("电子元器件/电子功能件"), false, "0.6 低关联副业必须被剔除");

  const mk = (code, name) => {
    const rows = Array.from({ length: 18 }, (_, i) => ({
      date: `202612${String(i + 1).padStart(2, "0")}`,
      open: 10,
      high: 11,
      low: 10,
      close: 11,
      preClose: 10,
      vol: 20_000_000,
      amt: 1_000_000_000,
    }));
    const ts = String(Math.floor(Date.UTC(2026, 11, 18, 1, 32, 0) / 1000));
    return extractStockMetrics({ code, name, rawBars: rows, thsItem: { first_limit_up_time: ts, open_num: 0 } });
  };
  const metricsMap = new Map([
    ["600444", mk("600444", "国机通用")],
    ["002001", mk("002001", "包装龙头")],
  ]);
  const resTopic = scorePoolBullBear(topicPool.codes, metricsMap, topicPool.codeToMatchedGroups, { minScore: 40 });
  const resInd = scorePoolBullBear(indPool.codes, metricsMap, indPool.codeToMatchedGroups, { minScore: 40 });
  const topicBull = resTopic.bulls.find((b) => b.code === "600444");
  const indBull = resInd.bulls.find((b) => b.code === "002001");
  assert.ok(topicBull && indBull);
  assert.equal(topicBull.weightFactor, 1);
  assert.equal(indBull.weightFactor, 0.78);
  assert.ok(topicBull.totalScore > indBull.totalScore, "同形态下炒作题材满分权重应显著高于静态主业×0.78");
});

test("classifyQuotaError 准确识别 402/429/401", () => {
  assert.equal(classifyQuotaError(402, "Insufficient Balance").code, "INSUFFICIENT_BALANCE");
  assert.equal(classifyQuotaError(429, "rate limit").code, "RATE_LIMITED");
  assert.equal(classifyQuotaError(401, "invalid api key").code, "INVALID_KEY");
  assert.equal(classifyQuotaError(500, "server error"), null);
});

test("规则 A & 规则 B：短期炒作股异动换线及超 30 交易日自动淘汰，持久核心股不受影响", () => {
  const now = new Date().toISOString();
  const topicsData = {
    version: 1,
    revision: "rev-2",
    topics: [
      { id: "t-a", title: "电池", node_type: "text", stock_code: null, notes: [], children: [
        { id: "sub-1", title: "固态电池", node_type: "text", stock_code: null, notes: [], children: [
          { id: "s-1", title: "临时股1", node_type: "stock", stock_code: "000001", notes: [], children: [], style: {}, collapsed: false, created_at: now, updated_at: now },
        ], style: {}, collapsed: false, created_at: now, updated_at: now },
        { id: "s-2", title: "核心股2", node_type: "stock", stock_code: "000002", notes: [], children: [], style: {}, collapsed: false, created_at: now, updated_at: now },
        { id: "s-3", title: "过期股3", node_type: "stock", stock_code: "000003", notes: [], children: [], style: {}, collapsed: false, created_at: now, updated_at: now },
      ], style: {}, collapsed: false, created_at: now, updated_at: now },
    ],
  };
  const lifecycleStore = {
    members: {
      "000001|电池": { code: "000001", name: "临时股1", rootTopic: "电池", subGroup: "固态电池", kind: "transient", lastSignalDate: "2026-12-20" },
      "000002|电池": { code: "000002", name: "核心股2", rootTopic: "电池", subGroup: null, kind: "permanent", lastSignalDate: "2026-10-01" },
      "000003|电池": { code: "000003", name: "过期股3", rootTopic: "电池", subGroup: null, kind: "transient", lastSignalDate: "2026-10-01" },
    },
  };

  // 规则 A：000001 再次异动但只提可控核聚变不再提电池 -> 自动从电池（及空子分组固态电池）删除
  const rec = reconcileTransientOnNewSignal({
    topicsData,
    lifecycleStore,
    code: "000001",
    newRootTopic: "可控核聚变",
    rawReason: "可控核聚变+超导磁体",
    signalDate: "2026-12-30",
  });
  assert.equal(rec.changed, true);
  assert.equal(rec.removedTopics.length, 1);
  assert.equal(rec.removedTopics[0].rootTopic, "电池");

  // 规则 B：构造 35 个交易日，000003 超 30 日自动删除，000002 为 permanent 保留
  const tradingDays = Array.from({ length: 40 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  tradingDays[0] = "2026-10-01";
  const exp = pruneExpiredTransientMembers({
    topicsData,
    lifecycleStore,
    tradingDays,
    currentDate: tradingDays[35],
    maxIdleTradingDays: 30,
  });
  assert.equal(exp.changed, true);
  assert.equal(exp.prunedItems.length, 1);
  assert.equal(exp.prunedItems[0].code, "000003");

  validateTopics(topicsData);
  const bat = topicsData.topics[0];
  assert.deepEqual(bat.children.map((c) => c.stock_code), ["000002"]);
});

test("并集池只读 highRelCodes 且跨题材排他生效（兰石重装不再串进电池）", () => {
  const topicsData = {
    topics: [
      { title: "可控核聚变", children: [{ node_type: "stock", stock_code: "603169", stock_name: "兰石重装" }] },
      { title: "电池", children: [{ node_type: "stock", stock_code: "603906", stock_name: "龙蟠科技" }] },
    ],
  };
  const conceptRegistry = {
    concepts: {
      锂电池概念: {
        id: "02003574",
        name: "锂电池概念",
        // 原始大筐 600 只里混入了 603169 兰石重装
        codes: ["603906", "603169", "002812"],
        // 经高相关核验后只保留 603906, 002812（且即使含了 603169 也会被跨题材排他拦截）
        highRelCodes: ["603906", "002812", "603169"],
      },
    },
    topicConceptLinks: {
      电池: ["锂电池概念"],
    },
  };
  const index = buildUnifiedSectorIndex(topicsData, { stocks: [] }, conceptRegistry);
  const batPool = index.getStockUnionPool("603906");
  assert.equal(batPool.codes.includes("002812"), true);
  assert.equal(batPool.codes.includes("603169"), false, "已明确归入可控核聚变的兰石重装严禁串进电池池");
});

test("点时题材还原：严格剔除未来题材（零未来函数）", () => {
  const tradingDays = [
    "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16",
    "2026-12-23", "2026-12-24", "2026-12-25",
  ];
  const topicsData = {
    version: 1,
    topics: [
      {
        id: "t1",
        title: "算力",
        children: [
          { node_type: "stock", stock_code: "000001", stock_name: "核心股" },
          { node_type: "stock", stock_code: "000002", stock_name: "未来炒作股" },
        ],
      },
    ],
  };
  const lifecycleStore = {
    version: 1,
    members: {
      "000001|算力": { code: "000001", name: "核心股", rootTopic: "算力", kind: "permanent", firstSeenDate: "2026-12-25", lastSignalDate: "2026-12-25" },
      "000002|算力": { code: "000002", name: "未来炒作股", rootTopic: "算力", kind: "transient", firstSeenDate: "2026-12-25", lastSignalDate: "2026-12-25" },
    },
  };
  const pit = buildPointInTimeTopics({
    topicsData,
    lifecycleStore,
    tradingDays,
    asOfDate: "2026-11-16",
    maxIdleTradingDays: 30,
  });
  assert.equal(extractStockTopicsFromTree(pit.topicsData, "000001").length, 1);
  assert.equal(extractStockTopicsFromTree(pit.topicsData, "000002").length, 0);
});

test("点时题材还原：历史已过期短期炒作股在当时日期准确还原为算力/GPU芯片", () => {
  const tradingDays = [];
  for (let i = 1; i <= 40; i += 1) {
    const d = new Date(Date.UTC(2026, 10, 1 + i));
    tradingDays.push(d.toISOString().slice(0, 10));
  }
  const d1113 = tradingDays[12];
  const d1116 = tradingDays[14];
  const dEnd = tradingDays[39];
  // 今日实时题材库已经清理掉 002685
  const topicsData = {
    version: 1,
    topics: [{ id: "t1", title: "算力", children: [] }],
  };
  const historyStore = {
    version: 1,
    byDate: {
      [d1113]: {
        "002685": { name: "华东重机", reason: "GPU芯片+港口装卸设备+三季报增长" },
      },
    },
  };
  const decisionsStore = {
    version: 1,
    decisions: {
      "002685|GPU芯片+港口装卸设备+三季报增长": {
        code: "002685",
        name: "华东重机",
        rootTopic: "算力",
        subGroup: "GPU芯片",
        source: "deepseek",
      },
    },
  };
  // 查 11-16 时（距 11-13 仅 2 个交易日）必须还原出来
  const pitNov = buildPointInTimeTopics({
    topicsData,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore,
    tradingDays,
    asOfDate: d1116,
    maxIdleTradingDays: 20,
  });
  const novTopics = extractStockTopicsFromTree(pitNov.topicsData, "002685", pitNov.signalMetaByCode);
  assert.equal(novTopics.length, 1);
  assert.equal(novTopics[0].topicTitle, "算力");
  assert.equal(novTopics[0].subPath, "GPU芯片");
  assert.equal(novTopics[0].signalDate, d1113);

  // 查最新日（已超 20 交易日）必须保持过期不存在
  const pitNow = buildPointInTimeTopics({
    topicsData,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore,
    tradingDays,
    asOfDate: dEnd,
    maxIdleTradingDays: 20,
  });
  assert.equal(extractStockTopicsFromTree(pitNow.topicsData, "002685", pitNow.signalMetaByCode).length, 0);
});

test("双池零未来函数：持久高相关股保留不动，12月短期炒作股与新概念链接在8月回测中完全不可见", () => {
  const topicsData = {
    version: 1,
    topics: [
      {
        title: "电池",
        children: [
          { node_type: "stock", stock_code: "300750", stock_name: "宁德时代" },
          { node_type: "stock", stock_code: "002888", stock_name: "高相关核心股" },
          { node_type: "stock", stock_code: "002999", stock_name: "B股短期炒作" },
        ],
      },
    ],
  };
  const lifecycleStore = {
    version: 1,
    members: {
      "002888|电池": {
        code: "002888",
        name: "高相关核心股",
        rootTopic: "电池",
        kind: "permanent",
        firstSeenDate: "2026-12-10",
        lastSignalDate: "2026-12-10",
      },
      "002999|电池": {
        code: "002999",
        name: "B股短期炒作",
        rootTopic: "电池",
        kind: "transient",
        firstSeenDate: "2026-12-10",
        lastSignalDate: "2026-12-10",
      },
    },
  };
  const conceptRegistry = {
    concepts: {
      锂电池: { id: "C1", name: "锂电池", firstSeenDate: "2024-01-01", highRelCodes: ["300750", "002888"] },
      固态新概念: { id: "C2", name: "固态新概念", firstSeenDate: "2026-12-10", highRelCodes: ["002999"] },
    },
    topicConceptLinks: {
      电池: ["锂电池", "固态新概念"],
    },
    linkFirstSeen: {
      电池: { 锂电池: "2024-01-01", 固态新概念: "2026-12-10" },
    },
  };

  // 8月回测：持久高相关核心股(002888)与手工股(300750)保留不动；短期炒作B股(002999)与固态新概念不可见
  const augTopics = buildPointInTimeTopics({
    topicsData,
    lifecycleStore,
    asOfDate: "2026-08-15",
  });
  const augBatteryCodes = augTopics.topicsData.topics[0].children.map((c) => c.stock_code).sort();
  assert.deepEqual(augBatteryCodes, ["002888", "300750"]);

  const augConcepts = buildPointInTimeConceptRegistry({ conceptRegistry, asOfDate: "2026-08-15" });
  assert.deepEqual(augConcepts.topicConceptLinks["电池"], ["锂电池"]);
  assert.equal("固态新概念" in augConcepts.concepts, false);

  // 12月回测：短期炒作B股与固态新概念均正常可见
  const decTopics = buildPointInTimeTopics({
    topicsData,
    lifecycleStore,
    asOfDate: "2026-12-15",
  });
  const decBatteryCodes = decTopics.topicsData.topics[0].children.map((c) => c.stock_code);
  assert.ok(decBatteryCodes.includes("002999"));
  assert.ok(decBatteryCodes.includes("002888"));

  const decConcepts = buildPointInTimeConceptRegistry({ conceptRegistry, asOfDate: "2026-12-15" });
  assert.deepEqual(decConcepts.topicConceptLinks["电池"], ["锂电池", "固态新概念"]);
  assert.equal("固态新概念" in decConcepts.concepts, true);

  // stripLifecycleMembersFromTopics：仅剥离短期炒作股(transient)，保留持久高相关股(permanent)与手工静态股
  const stripped = stripLifecycleMembersFromTopics(topicsData, lifecycleStore);
  assert.deepEqual(stripped.topicsData.topics[0].children.map((c) => c.stock_code).sort(), ["002888", "300750"]);
});
