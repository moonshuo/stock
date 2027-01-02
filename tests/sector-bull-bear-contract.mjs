import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUnifiedSectorIndex,
  extractStockMetrics,
  getLimitRatioPct,
  scoreBearCandidate,
  scoreBullCandidate,
  scorePoolBullBear,
} from "../lib/sector-bull-bear.js";

function makeBars(rows) {
  let prevClose = 10;
  return rows.map((r, idx) => {
    const dayNum = idx + 1;
    const date = `202612${String(dayNum).padStart(2, "0")}`;
    const pc = r.preClose ?? prevClose;
    const close = Number(r.close ?? pc * (1 + (r.pct || 0) / 100));
    const open = Number(r.open ?? pc * (1 + (r.openPct ?? 0) / 100));
    const high = Number(r.high ?? Math.max(open, close) * (1 + (r.highExtra ?? 0) / 100));
    const low = Number(r.low ?? Math.min(open, close) * (1 - (r.lowExtra ?? 0) / 100));
    const vol = Number(r.vol ?? 1_000_000);
    const amt = Number(r.amt ?? vol * close);
    prevClose = close;
    return { date, open, high, low, close, preClose: pc, vol, amt };
  });
}

test("方案A并集池：已归类题材股只看题材池，未归类股回退静态产业且排除管理分组", () => {
  const topicsData = {
    topics: [
      {
        title: "AI短剧",
        children: [
          { node_type: "stock", stock_code: "603103", stock_name: "横店影视" },
          { node_type: "stock", stock_code: "300413", stock_name: "芒果超媒" },
        ],
      },
      {
        title: "未分类题材库",
        children: [{ node_type: "stock", stock_code: "000001", stock_name: "平安银行" }],
      },
      {
        title: "总结位",
        children: [{ node_type: "stock", stock_code: "000002", stock_name: "万科A" }],
      },
      {
        title: "动态仓",
        dynamic: true,
        children: [{ node_type: "stock", stock_code: "600000", stock_name: "浦发银行" }],
      },
    ],
  };
  const sectorMapData = {
    stocks: [
      {
        code: "603103",
        name: "横店影视",
        classifications: [{ primary_sector: "消费", secondary_sector: "文化传媒与娱乐" }],
      },
      {
        code: "601595",
        name: "上海电影",
        classifications: [{ primary_sector: "消费", secondary_sector: "文化传媒与娱乐" }],
      },
      {
        code: "300413",
        name: "芒果超媒",
        classifications: [{ primary_sector: "消费", secondary_sector: "文化传媒与娱乐" }],
      },
    ],
  };

  const index = buildUnifiedSectorIndex(topicsData, sectorMapData);
  // 已归类题材股：只看题材池，不再混入静态产业成员 601595
  const pool = index.getStockUnionPool("603103");
  assert.deepEqual(pool.codes.sort(), ["300413", "603103"]);
  assert.equal(pool.groups.length, 1);
  assert.equal(pool.groups[0].key, "topic:AI短剧");
  assert.equal(pool.codeToMatchedGroups.get("300413").length, 1);
  // 未归类股：回退静态产业池
  const fallbackPool = index.getStockUnionPool("601595");
  assert.deepEqual(fallbackPool.codes.sort(), ["300413", "601595", "603103"]);
  assert.equal(fallbackPool.groups.length, 1);
  assert.equal(fallbackPool.groups[0].type, "sector");
  assert.equal(index.groupToCodes.has("topic:未分类题材库"), false);
  assert.equal(index.groupToCodes.has("topic:总结位"), false);
  assert.equal(index.groupToCodes.has("topic:动态仓"), false);
});

test("涨跌幅板幅识别正确", () => {
  assert.equal(getLimitRatioPct("603103", "横店影视"), 10);
  assert.equal(getLimitRatioPct("300413", "芒果超媒"), 20);
  assert.equal(getLimitRatioPct("300044", "*ST赛为"), 20);
  assert.equal(getLimitRatioPct("688066", "*ST航图"), 20);
  assert.equal(getLimitRatioPct("688001", "华兴源创"), 20);
  assert.equal(getLimitRatioPct("000001", "*ST测试"), 5);
  assert.equal(getLimitRatioPct("002547", "*ST春兴", [{ preClose: 10, high: 10.9, low: 9.8, close: 10.8 }]), 10);
  assert.equal(getLimitRatioPct("920001", "北证测试"), 30);
});

test("最大空头：4连板高位炸板大回落（天融信原型）拿核心高分", () => {
  const rows = [
    ...Array.from({ length: 15 }, () => ({ pct: 0.5, vol: 10_000_000 })),
    { pct: 10, vol: 15_000_000 },
    { pct: 10, vol: 18_000_000 },
    { pct: 10, vol: 22_000_000 },
    { pct: 10, vol: 25_000_000 },
    // 第20日高开+7.5%，触板+10%，炸板回落至+1.76%
    { openPct: 7.5, highExtra: 2.5, pct: 1.76, lowExtra: 1.86, vol: 45_000_000, amt: 1_800_000_000 },
  ];
  const m = extractStockMetrics({ code: "002212", name: "天融信", rawBars: makeBars(rows) });
  assert.equal(m.prevConsecutiveLimitUps, 4);
  assert.equal(m.isBrokenBoard, true);
  assert.ok(m.drawdownFromHigh >= 8);

  const bear = scoreBearCandidate(m);
  assert.ok(bear, "高位炸板长上影必须入围空头");
  assert.ok(bear.totalScore >= 80, `期望 >= 80 分，实际 ${bear.totalScore}`);
  assert.equal(bear.tier, "核心空头");

  // 炸板股绝不应进入多头榜
  assert.equal(scoreBullCandidate(m), null);
});

test("最大空头：连续跌停（锋龙股份原型）高分，跌停后未修复阴跌可留存但低于直接跌停", () => {
  const baseRows = [
    ...Array.from({ length: 12 }, () => ({ pct: 0.3, vol: 5_000_000 })),
    { pct: 10, vol: 12_000_000 },
    { pct: 10, vol: 14_000_000 },
    { pct: 7.38, highExtra: 2.5, vol: 20_000_000 },
    { pct: -10, vol: 18_000_000, amt: 900_000_000 },
    { pct: 5.18, vol: 16_000_000 },
    { pct: -10, vol: 22_000_000, amt: 1_000_000_000 },
  ];
  const mLimitDown = extractStockMetrics({ code: "002931", name: "锋龙股份", rawBars: makeBars(baseRows) });
  const bearLimitDown = scoreBearCandidate(mLimitDown);
  assert.ok(bearLimitDown && bearLimitDown.totalScore >= 75, `期望 >= 75 分（核心空头），实际 ${bearLimitDown?.totalScore}`);
  assert.equal(bearLimitDown.tier, "核心空头");

  const afterRows = [
    ...baseRows,
    { pct: -3.5, vol: 12_000_000, amt: 500_000_000 },
  ];
  const mCarry = extractStockMetrics({ code: "002931", name: "锋龙股份", rawBars: makeBars(afterRows) });
  assert.equal(mCarry.recentUnrepairedBear, true);
  const bearCarry = scoreBearCandidate(mCarry);
  assert.ok(bearCarry, "跌停后未修复继续阴跌应保留余温进入空头榜");
  assert.ok(bearCarry.totalScore < bearLimitDown.totalScore, "余温阴跌分数应低于当日跌停");
});

test("普通小阴小阳被空头与多头门槛过滤", () => {
  const rows = [
    ...Array.from({ length: 15 }, () => ({ pct: 0.2, vol: 5_000_000 })),
    { pct: -1.2, highExtra: 1.0, vol: 5_000_000 },
  ];
  const m = extractStockMetrics({ code: "600001", name: "平淡股", rawBars: makeBars(rows) });
  assert.equal(scoreBearCandidate(m), null);
  assert.equal(scoreBullCandidate(m), null);
});

test("最大多头：早盘秒板与一字板高于午后板，并集池正常输出多只多空标杆", () => {
  const baseHist = Array.from({ length: 15 }, () => ({ pct: 0.3, vol: 8_000_000 }));
  const earlyTs = String(Math.floor(Date.UTC(2026, 11, 30, 1, 32, 0) / 1000)); // 09:32:00 CST
  const lateTs = String(Math.floor(Date.UTC(2026, 11, 30, 6, 40, 0) / 1000)); // 14:40:00 CST

  const earlyM = extractStockMetrics({
    code: "603103",
    name: "早盘龙",
    rawBars: makeBars([...baseHist, { pct: 10, vol: 12_000_000 }, { pct: 10, vol: 15_000_000, amt: 900_000_000 }]),
    thsItem: { first_limit_up_time: earlyTs, open_num: 0, limit_up_type: "换手板" },
  });
  const lateM = extractStockMetrics({
    code: "603104",
    name: "尾盘板",
    rawBars: makeBars([...baseHist, { pct: 1, vol: 8_000_000 }, { pct: 10, vol: 12_000_000, amt: 500_000_000 }]),
    thsItem: { first_limit_up_time: lateTs, open_num: 3, limit_up_type: "换手板" },
  });
  const bearM = extractStockMetrics({
    code: "603105",
    name: "炸板空",
    rawBars: makeBars([
      ...baseHist,
      { pct: 10, vol: 12_000_000 },
      { pct: 10, vol: 14_000_000 },
      { openPct: 6, highExtra: 4, pct: -1, vol: 30_000_000, amt: 1_200_000_000 },
    ]),
  });

  const metricsMap = new Map([
    ["603103", earlyM],
    ["603104", lateM],
    ["603105", bearM],
  ]);
  const res = scorePoolBullBear(["603103", "603104", "603105"], metricsMap, new Map(), { minScore: 40 });
  assert.equal(res.bulls.length, 2);
  assert.equal(res.bulls[0].code, "603103");
  assert.ok(res.bulls[0].totalScore > res.bulls[1].totalScore);
  assert.equal(res.bears.length, 1);
  assert.equal(res.bears[0].code, "603105");
});

test("ST/*ST 股被严格剔除出多头/空头标杆池", () => {
  const hist = Array.from({ length: 15 }, () => ({ pct: 0.2, vol: 5_000_000 }));
  const stBear = extractStockMetrics({
    code: "002501",
    name: "*ST利源",
    rawBars: makeBars([...hist, { pct: -10, vol: 12_000_000 }, { pct: -10, vol: 12_000_000 }]),
  });
  const stBull = extractStockMetrics({
    code: "002547",
    name: "ST春兴",
    rawBars: makeBars([...hist, { pct: 10, vol: 12_000_000 }, { pct: 10, vol: 12_000_000 }]),
  });
  assert.equal(scoreBearCandidate(stBear), null);
  assert.equal(scoreBullCandidate(stBull), null);
  const pool = scorePoolBullBear(
    ["002501", "002547"],
    new Map([["002501", stBear], ["002547", stBull]]),
    new Map(),
    { minScore: 10 },
  );
  assert.equal(pool.bears.length, 0);
  assert.equal(pool.bulls.length, 0);
});

test("空头评分随回落幅度与跌幅连续单调递增（无阶梯死区）", () => {
  const hist = [
    ...Array.from({ length: 14 }, () => ({ pct: 0.3, vol: 8_000_000 })),
    { pct: 10, vol: 12_000_000 },
    { pct: 10, vol: 14_000_000 },
  ];
  const makeBroken = (closePct) =>
    scoreBearCandidate(extractStockMetrics({
      code: "600888",
      name: "测试炸板",
      rawBars: makeBars([...hist, { openPct: 6, highExtra: 4, pct: closePct, vol: 25_000_000, amt: 800_000_000 }]),
    }));
  const b1 = makeBroken(5.0);
  const b2 = makeBroken(2.0);
  const b3 = makeBroken(-1.0);
  const b4 = makeBroken(-5.0);
  assert.ok(b1 && b2 && b3 && b4);
  assert.ok(
    b1.totalScore < b2.totalScore && b2.totalScore < b3.totalScore && b3.totalScore < b4.totalScore,
    `期望严格递增: ${b1.totalScore} < ${b2.totalScore} < ${b3.totalScore} < ${b4.totalScore}`,
  );
});
