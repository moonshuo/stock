import { buildCleanPermanentBacktestBaseline, buildHighRelPermanentBacktestBaseline, buildEphemeralConceptRegistry, buildPointInTimeTopics } from "../lib/ai-topic-classifier.js";
import test from "node:test";
import assert from "node:assert/strict";
import { simulatePortfolioBacktest } from "../lib/strategy-backtest-service.js";
import { isConceptLinkAllowed, sanitizeTopicConceptLinks } from "../lib/concept-registry.js";

function make5mBars(dateStr, specs) {
  return specs.map(([hhmm, open, high, low, close, volume]) => ({
    time: `${dateStr} ${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:00`,
    open,
    high,
    low,
    close,
    volume,
    amount: null,
  }));
}

test("仓位 1/4 + 100 股向下取整 + 双边万一手续费 + 资金守恒 + 仅 S 级买入", () => {
  const tradingDates = ["2026-12-01", "2026-12-02"];
  const buySignalsByDate = new Map([
    [
      "2026-12-01",
      [
        {
          code: "600001",
          name: "测试S",
          eligible: true,
          grade: "S",
          totalScore: 86,
          watchScore: 90,
          openPct: 2.0,
          openPrice: 10.0,
          bearScore: 28,
          bullScore: 23,
          selfScore: 17,
        },
        {
          code: "600002",
          name: "测试A",
          eligible: true,
          grade: "A",
          totalScore: 76,
          watchScore: 85,
          openPct: 1.5,
          openPrice: 10.0,
          bearScore: 24,
          bullScore: 20,
          selfScore: 15,
        },
      ],
    ],
  ]);
  const dailyBarsByDate = new Map([
    [
      "2026-12-01",
      new Map([
        ["600001", { date: "20261201", open: 10.0, high: 10.8, low: 9.9, close: 10.8, preClose: 9.8, vol: 100000, amt: 105000000 }],
        ["600002", { date: "20261201", open: 10.0, high: 10.5, low: 9.8, close: 10.2, preClose: 9.85, vol: 80000, amt: 81000000 }],
      ]),
    ],
    [
      "2026-12-02",
      new Map([
        ["600001", { date: "20261202", open: 10.8, high: 11.0, low: 10.5, close: 10.6, preClose: 10.8, vol: 120000, amt: 128000000 }],
      ]),
    ],
  ]);
  const allBarsByCode = new Map([
    [
      "600001",
      [
        { date: "20261130", open: 9.0, high: 9.8, low: 8.9, close: 9.8, preClose: 8.91, vol: 90000, amt: 85000000 },
        { date: "20261201", open: 10.0, high: 10.8, low: 9.9, close: 10.8, preClose: 9.8, vol: 100000, amt: 105000000 },
        { date: "20261202", open: 10.8, high: 11.0, low: 10.5, close: 10.6, preClose: 10.8, vol: 120000, amt: 128000000 },
      ],
    ],
  ]);

  const res = simulatePortfolioBacktest({
    tradingDates,
    buySignalsByDate,
    dailyBarsByDate,
    allBarsByCode,
    config: { initialCapital: 100000, positionFraction: 0.25, minGrade: "S", feeRate: 0.0001 },
  });

  // 仅 S 级买入；A 级跳过
  assert.equal(res.summary.totalBuyCount, 1);
  const buy = res.dailyLogs[0].buyEvents[0];
  assert.equal(buy.code, "600001");
  // 25000 / (10 * 1.0001) = 2499.75 -> 向下取整 2400 股
  assert.equal(buy.shares, 2400);
  assert.equal(buy.amount, 24000);
  assert.equal(buy.fee, 2.4);

  // T+1: 买入当日不可卖出
  assert.equal(res.dailyLogs[0].sellEvents.length, 0);

  // 次日未封板尾盘全清
  assert.equal(res.dailyLogs[1].sellEvents.length, 1);
  const sell = res.dailyLogs[1].sellEvents[0];
  assert.equal(sell.shares, 2400);
  assert.equal(sell.price, 10.6);
  const expectedNet = 2400 * 10.6 - 2400 * 10.6 * 0.0001 - 24000 - 2.4;
  assert.ok(Math.abs(sell.netPnl - expectedNet) < 0.02);
  assert.ok(Math.abs(res.summary.finalEquity - (100000 + expectedNet)) < 0.02);
});

test("5m 两波上攻衰竭：首次减半、二次全清，含精确时间与原因", () => {
  const tradingDates = ["2026-12-01", "2026-12-02"];
  const buySignalsByDate = new Map([
    [
      "2026-12-01",
      [
        {
          code: "603906",
          name: "龙蟠科技",
          eligible: true,
          grade: "S",
          totalScore: 84,
          watchScore: 92,
          openPct: 1.5,
          openPrice: 10.0,
          bearScore: 28,
          bullScore: 22,
          selfScore: 16,
        },
      ],
    ],
  ]);
  const dailyBarsByDate = new Map([
    [
      "2026-12-01",
      new Map([
        ["603906", { date: "20261201", open: 10.0, high: 10.0, low: 9.8, close: 10.0, preClose: 9.09, vol: 100000, amt: 100000000 }],
      ]),
    ],
    [
      "2026-12-02",
      new Map([
        ["603906", { date: "20261202", open: 10.2, high: 10.8, low: 10.1, close: 10.1, preClose: 10.0, vol: 160000, amt: 165000000 }],
      ]),
    ],
  ]);
  const allBarsByCode = new Map([
    [
      "603906",
      [
        { date: "20261201", open: 10.0, high: 10.0, low: 9.8, close: 10.0, preClose: 9.09, vol: 100000, amt: 100000000 },
        { date: "20261202", open: 10.2, high: 10.8, low: 10.1, close: 10.1, preClose: 10.0, vol: 160000, amt: 165000000 },
      ],
    ],
  ]);
  const bars5m = make5mBars("2026-12-02", [
    ["0935", 10.2, 10.5, 10.15, 10.48, 50000],  // wave1 high ~10.48 (+4.8%), high vol
    ["0940", 10.45, 10.46, 10.30, 10.34, 10000], // minsSinceHigh=5, dd=1.4%, fading -> Wave 1!
    ["0945", 10.34, 10.38, 10.28, 10.32, 8000],
    ["1310", 10.40, 10.80, 10.38, 10.78, 40000], // > 10.48*1.005 -> re-arm wave2, high 10.78 (+7.8%)
    ["1315", 10.75, 10.76, 10.58, 10.60, 10000], // minsSinceHigh=5, dd=1.8%, fading -> Wave 2!
    ["1320", 10.60, 10.62, 10.50, 10.52, 8000],
  ]);
  const intraday5mByDateCode = new Map([["2026-12-02:603906", bars5m]]);

  const res = simulatePortfolioBacktest({
    tradingDates,
    buySignalsByDate,
    dailyBarsByDate,
    allBarsByCode,
    intraday5mByDateCode,
    config: { initialCapital: 100000, positionFraction: 0.25, minGrade: "S", feeRate: 0.0001 },
  });

  const sells = res.dailyLogs[1].sellEvents;
  assert.equal(sells.length, 2);
  assert.equal(sells[0].sellType, "首次衰竭减仓");
  assert.equal(sells[0].shares, 1200);
  assert.equal(sells[0].time, "09:40");
  assert.equal(sells[0].dataGranularity, "5m");
  assert.equal(sells[1].sellType, "全部清仓");
  assert.equal(sells[1].shares, 1200);
  assert.equal(sells[1].time, "13:15");
  assert.equal(res.openPositions.length, 0);
});

test("封死涨停隔夜持有至 T+2；竞价大幅低开 09:25 直接全清", () => {
  const tradingDates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const buySignalsByDate = new Map([
    [
      "2026-12-01",
      [
        {
          code: "601068",
          name: "中铝国际",
          eligible: true,
          grade: "S",
          totalScore: 88,
          watchScore: 95,
          openPct: 2.0,
          openPrice: 10.0,
        },
      ],
    ],
  ]);
  const dailyBarsByDate = new Map([
    ["2026-12-01", new Map([["601068", { date: "20261201", open: 10.0, high: 11.0, low: 9.9, close: 11.0, preClose: 10.0, vol: 50000, amt: 52000000 }]])],
    ["2026-12-02", new Map([["601068", { date: "20261202", open: 12.1, high: 12.1, low: 12.1, close: 12.1, preClose: 11.0, vol: 20000, amt: 24200000 }]])],
    ["2026-12-03", new Map([["601068", { date: "20261203", open: 11.7, high: 11.8, low: 11.0, close: 11.1, preClose: 12.1, vol: 90000, amt: 102000000 }]])],
  ]);
  const allBarsByCode = new Map([
    [
      "601068",
      [
        { date: "20261201", open: 10.0, high: 11.0, low: 9.9, close: 11.0, preClose: 10.0, vol: 50000, amt: 52000000 },
        { date: "20261202", open: 12.1, high: 12.1, low: 12.1, close: 12.1, preClose: 11.0, vol: 20000, amt: 24200000 },
        { date: "20261203", open: 11.7, high: 11.8, low: 11.0, close: 11.1, preClose: 12.1, vol: 90000, amt: 102000000 },
      ],
    ],
  ]);

  const res = simulatePortfolioBacktest({
    tradingDates,
    buySignalsByDate,
    dailyBarsByDate,
    allBarsByCode,
    config: { initialCapital: 100000, positionFraction: 0.25, minGrade: "S", feeRate: 0.0001 },
  });

  // 12-02 封死涨停 -> 不卖
  assert.equal(res.dailyLogs[1].sellEvents.length, 0);
  assert.equal(res.dailyLogs[1].endHoldings.length, 1);

  // 12-03 开盘 -3.31% <= -2.5% -> 09:25 竞价直接清仓
  assert.equal(res.dailyLogs[2].sellEvents.length, 1);
  assert.equal(res.dailyLogs[2].sellEvents[0].time, "09:25");
  assert.equal(res.dailyLogs[2].sellEvents[0].sellType, "竞价清仓");
  assert.equal(res.dailyLogs[2].sellEvents[0].price, 11.7);
});

test("buildCleanPermanentBacktestBaseline 彻底剥离 AI permanent/transient 与决策记录，仅保留手工核心题材", () => {
  const liveTopics = {
    version: 1,
    topics: [
      {
        title: "电池",
        children: [
          { node_type: "stock", stock_code: "300750", title: "宁德时代" },
          { node_type: "stock", stock_code: "603113", title: "AI永久入库股" },
          { node_type: "stock", stock_code: "603999", title: "AI临时入库股" },
        ],
      },
      {
        title: "AI新建12月题材",
        children: [{ node_type: "stock", stock_code: "603888", title: "AI新建股" }],
      },
    ],
  };
  const lifecycle = {
    version: 1,
    members: {
      "603113|电池": { code: "603113", rootTopic: "电池", kind: "permanent" },
      "603999|电池": { code: "603999", rootTopic: "电池", kind: "transient" },
    },
  };
  const decisions = {
    version: 1,
    decisions: {
      "603888|12月题材": { code: "603888", rootTopic: "AI新建12月题材" },
    },
  };
  const cleaned = buildCleanPermanentBacktestBaseline(liveTopics, lifecycle, decisions);
  assert.equal(cleaned.keptRootCount, 1);
  assert.equal(cleaned.keptStockCount, 1);
  assert.equal(cleaned.topicsData.topics[0].title, "电池");
  assert.deepEqual(cleaned.topicsData.topics[0].children.map((c) => c.stock_code), ["300750"]);

  const baseConceptPool = {
    concepts: { 锂电池概念: { codes: ["300750"] }, 十二月新概念: { codes: ["603888"] } },
    topicConceptLinks: { 电池: ["锂电池概念"] },
  };
  const julyEphemeral = buildEphemeralConceptRegistry(baseConceptPool, new Map());
  assert.deepEqual(Object.keys(julyEphemeral.concepts), ["锂电池概念"]);
  assert.equal("十二月新概念" in julyEphemeral.concepts, false);
  // 原基准对象不被污染
  assert.deepEqual(baseConceptPool.topicConceptLinks["电池"], ["锂电池概念"]);
});

test("全自动内存动态建题材与概念激活：<= signalDate 自动可见，< signalDate 不可见且不污染基准池", () => {
  const baseTopics = { version: 1, topics: [] };
  const historyStore = {
    version: 1,
    byDate: {
      "2026-07-10": {
        "605011": { name: "杭州热电", reason: "热电联产+集中供热" },
      },
    },
  };
  const decisionsStore = {
    version: 1,
    decisions: {
      "605011|热电联产+集中供热": {
        code: "605011",
        name: "杭州热电",
        rootTopic: "电力",
        subGroup: "热电联产",
        conceptName: "电力行业",
        resolvedConceptName: "火电概念",
        source: "deepseek",
      },
    },
  };
  const baseConceptPool = {
    concepts: {
      火电概念: { id: "C_HD", name: "火电概念", highRelCodes: ["605011", "600011"] },
      电池概念: { id: "C_DC", name: "电池概念", highRelCodes: ["300750"] },
    },
    topicConceptLinks: {},
  };
  const tradingDays = ["2026-07-08", "2026-07-09", "2026-07-10", "2026-07-13"];

  // 07-09 早于信号日：电力题材不存在，概念也不激活
  const pitBefore = buildPointInTimeTopics({
    topicsData: baseTopics,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore,
    tradingDays,
    asOfDate: "2026-07-09",
    maxIdleTradingDays: 30,
  });
  assert.equal(pitBefore.topicsData.topics.length, 0);
  const regBefore = buildEphemeralConceptRegistry(baseConceptPool, pitBefore.activatedConcepts);
  assert.equal(Object.keys(regBefore.topicConceptLinks).length, 0);

  // 07-10 当日及之后：自动创建「电力/热电联产」并激活「火电概念」，且不污染原 baseConceptPool
  const pitAfter = buildPointInTimeTopics({
    topicsData: baseTopics,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore,
    tradingDays,
    asOfDate: "2026-07-13",
    maxIdleTradingDays: 30,
  });
  assert.equal(pitAfter.topicsData.topics.length, 1);
  assert.equal(pitAfter.topicsData.topics[0].title, "电力");
  const regAfter = buildEphemeralConceptRegistry(baseConceptPool, pitAfter.activatedConcepts);
  assert.deepEqual(regAfter.topicConceptLinks["电力"], ["火电概念"]);
  assert.deepEqual(baseConceptPool.topicConceptLinks, {});
});


test("v3 高相关基线：永久保留高相关主业股与手工股，彻底剥离纯炒作股且仅在异动窗口重放", () => {
  const liveTopics = {
    version: 1,
    topics: [
      {
        title: "电力",
        children: [
          { node_type: "text", title: "热电联产", children: [{ node_type: "stock", stock_code: "605011", title: "杭州热电" }] },
        ],
      },
      {
        title: "可控核聚变",
        children: [
          { node_type: "stock", stock_code: "002735", title: "王子新材" },
        ],
      },
      {
        title: "电池",
        children: [
          { node_type: "stock", stock_code: "300750", title: "宁德时代" },
        ],
      },
    ],
  };
  const conceptRegistry = {
    concepts: {
      电力概念: { id: "C_DL", name: "电力概念", highRelCodes: ["605011", "600011"] },
      可控核聚变: { id: "C_HF", name: "可控核聚变", highRelCodes: ["601985"] },
    },
    topicConceptLinks: {
      电力: ["电力概念"],
      可控核聚变: ["可控核聚变"],
    },
  };
  const sectorMapData = { stocks: [] };
  const lifecycle = {
    version: 1,
    members: {
      "605011|电力": { code: "605011", rootTopic: "电力", kind: "permanent", firstSeenDate: "2026-12-30" },
      "002735|可控核聚变": { code: "002735", rootTopic: "可控核聚变", kind: "transient", firstSeenDate: "2026-12-10" },
    },
  };
  const decisions = {
    decisions: {
      "605011|热电": { code: "605011", name: "杭州热电", rootTopic: "电力", subGroup: "热电联产", source: "deepseek" },
      "002735|核聚变炒作": { code: "002735", name: "王子新材", rootTopic: "可控核聚变", source: "deepseek" },
    },
  };

  const v3 = buildHighRelPermanentBacktestBaseline(liveTopics, conceptRegistry, sectorMapData, {
    lifecycleStore: lifecycle,
    decisionsStore: decisions,
  });
  assert.equal(v3.removedTransientCount, 1);
  assert.equal(v3.keptRootCount, 2);
  assert.equal(v3.keptStockCount, 2);
  const keptRoots = v3.topicsData.topics.map((t) => t.title).sort();
  assert.deepEqual(keptRoots, ["电力", "电池"]);

  // 验证纯炒作股 002735 在发生日之前（2026-07-10）不可见，但在 [signalDate .. signalDate+30] 内临时重放可见
  const historyStore = {
    version: 1,
    byDate: {
      "2026-12-10": { "002735": { name: "王子新材", reason: "核聚变炒作" } },
    },
  };
  const tradingDays = ["2026-07-10", "2026-12-09", "2026-12-10", "2026-12-11"];
  const pitJuly = buildPointInTimeTopics({
    topicsData: v3.topicsData,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore: decisions,
    tradingDays,
    asOfDate: "2026-07-10",
    maxIdleTradingDays: 30,
  });
  assert.equal(pitJuly.topicsData.topics.some((t) => t.title === "可控核聚变"), false);
  assert.equal(pitJuly.topicsData.topics.some((t) => t.title === "电力"), true);

  const pitDec = buildPointInTimeTopics({
    topicsData: v3.topicsData,
    lifecycleStore: { version: 1, members: {} },
    historyStore,
    decisionsStore: decisions,
    tradingDays,
    asOfDate: "2026-12-11",
    maxIdleTradingDays: 30,
  });
  assert.equal(pitDec.topicsData.topics.some((t) => t.title === "可控核聚变"), true);
});


test("概念链接白名单收紧：剔除宽泛/串线概念且内存重放不会复活被禁链接", () => {
  assert.equal(isConceptLinkAllowed("网络安全", "网络安全"), true);
  assert.equal(isConceptLinkAllowed("网络安全", "数据安全"), true);
  assert.equal(isConceptLinkAllowed("网络安全", "VPN"), true);
  assert.equal(isConceptLinkAllowed("网络安全", "大数据"), false);
  assert.equal(isConceptLinkAllowed("网络安全", "国产软件"), false);

  assert.equal(isConceptLinkAllowed("电力", "绿色电力"), true);
  assert.equal(isConceptLinkAllowed("电力", "特高压"), true);
  assert.equal(isConceptLinkAllowed("电力", "政府控股"), false);
  assert.equal(isConceptLinkAllowed("电力", "京津冀一体化"), false);
  assert.equal(isConceptLinkAllowed("电力", "华为概念"), false);

  assert.equal(isConceptLinkAllowed("人形机器人", "分散染料"), false);
  assert.equal(isConceptLinkAllowed("人形机器人", "房地产开发概念"), false);
  assert.equal(isConceptLinkAllowed("人形机器人", "人形机器人"), true);

  // 非白名单题材：自身同名宽泛概念允许，其它宽泛概念禁止
  assert.equal(isConceptLinkAllowed("数字经济", "数字经济"), true);
  assert.equal(isConceptLinkAllowed("未知小题材", "华为概念"), false);

  const concepts = {
    网络安全: { highRelCodes: ["002368"] },
    数据安全: { highRelCodes: ["002212"] },
    VPN: { highRelCodes: ["002467"] },
    大数据: { highRelCodes: ["600797"] },
    国产软件: { highRelCodes: ["600536"] },
    绿色电力: { highRelCodes: ["600011"] },
    政府控股: { highRelCodes: ["600001"] },
    分散染料: { highRelCodes: ["600352"] },
  };
  const sanitized = sanitizeTopicConceptLinks(
    {
      网络安全: ["网络安全", "数据安全", "VPN", "大数据", "国产软件"],
      电力: ["绿色电力", "政府控股"],
      人形机器人: ["分散染料"],
    },
    concepts,
    { 网络安全: { 网络安全: "2024-01-01", 大数据: "2026-12-21" } },
  );
  assert.deepEqual(sanitized.topicConceptLinks["网络安全"], ["网络安全", "数据安全", "VPN"]);
  assert.deepEqual(sanitized.topicConceptLinks["电力"], ["绿色电力"]);
  assert.equal("人形机器人" in sanitized.topicConceptLinks, false);
  assert.equal("大数据" in (sanitized.linkFirstSeen["网络安全"] || {}), false);

  // 验证 buildEphemeralConceptRegistry 不会把被禁宽泛概念在内存重放时重新挂回
  const activated = new Map([["网络安全", new Set(["大数据", "数据安全"])]]);
  const eph = buildEphemeralConceptRegistry(
    { concepts, topicConceptLinks: { 网络安全: ["网络安全"] } },
    activated,
  );
  assert.deepEqual(eph.topicConceptLinks["网络安全"], ["网络安全", "数据安全"]);
  assert.equal("大数据" in eph.concepts, false);
});
