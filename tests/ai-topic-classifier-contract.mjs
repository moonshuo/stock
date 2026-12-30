import test from "node:test";
import assert from "node:assert/strict";
import {
  applyClassificationToTopics,
  classifyQuotaError,
  fallbackRuleClassify,
  filterGenericReasonTags,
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

test("分层加权并集池：剔除低关联副业(<0.8)，高关联主业×0.78，炒作题材×1.0拉开差距", () => {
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
  const pool = index.getStockUnionPool("002735");
  const labels = pool.groups.map((g) => g.label);
  assert.ok(labels.includes("可控核聚变"));
  assert.ok(labels.includes("消费/包装材料"));
  assert.equal(labels.includes("电子元器件/电子功能件"), false, "0.6 低关联副业必须被剔除");
  assert.equal(labels.includes("军工装备/军工电子"), false, "0.4 低关联副业必须被剔除");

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
  const res = scorePoolBullBear(pool.codes, metricsMap, pool.codeToMatchedGroups, { minScore: 40 });
  const topicBull = res.bulls.find((b) => b.code === "600444");
  const indBull = res.bulls.find((b) => b.code === "002001");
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
