import test from "node:test";
import assert from "node:assert/strict";
import { detectMarketSession, estimateVwap, evaluateHoldingExit } from "../lib/exit-monitor-score.js";

test("detectMarketSession 正确识别 3 个关键时段", () => {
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

test("炸板回落 >= 2.5% 触发红色立即清仓", () => {
  const res = evaluateHoldingExit({
    holding: { code: "603169", name: "兰石重装", mode: "relay" },
    quote: { preClose: 10.0, open: 10.3, close: 10.65, high: 11.0, low: 10.2, amount: 0, vol: 0 },
    history: { ma5: 9.8, ma10: 9.3, prevLow: 9.4, prevWasLimitUp: true },
    session: { key: "early", label: "早盘黄金1小时" },
  });
  assert.equal(res.level, "red");
  assert.ok(res.reasons.some((r) => r.tag === "炸板"));
});

test("高点回落 >= 4% 破分时均线触发红色立即清仓", () => {
  const res = evaluateHoldingExit({
    holding: { code: "600410", name: "华胜天成", mode: "relay" },
    quote: { preClose: 10.0, open: 10.2, close: 10.05, high: 10.55, low: 10.0, amount: 103000000, vol: 10000000 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: false },
    session: { key: "midday", label: "盘中持续监控" },
  });
  assert.equal(res.level, "red");
  assert.ok(res.reasons.some((r) => r.tag === "盘中"));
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

test("封死涨停保持绿色持股格局，不误报价格类清仓", () => {
  const res = evaluateHoldingExit({
    holding: { code: "603169", name: "兰石重装", costPrice: 12.0, mode: "relay", stopLossPct: -5 },
    quote: { preClose: 10.0, open: 10.5, close: 11.0, high: 11.0, low: 10.4, amount: 0, vol: 0 },
    history: { ma5: 9.5, ma10: 9.0, prevLow: 9.2, prevWasLimitUp: true },
    peers: { topBulls: [{ code: "002735", name: "王子新材", pct: -5.0 }], topBears: [] },
    session: { key: "early", label: "早盘黄金1小时" },
  });
  assert.equal(res.level, "green");
  assert.equal(res.metrics.isLimitUpNow, true);
});

test("接力模式昨涨停今日小幅低开 -> 橙色预警；尾盘未晋级偏弱 -> 红色清仓", () => {
  const early = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 9.85, close: 9.92, high: 10.0, low: 9.8, amount: 0, vol: 0 },
    history: { ma5: 9.4, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    session: { key: "auction", label: "09:25 竞价定盘" },
  });
  assert.equal(early.level, "orange");

  const late = evaluateHoldingExit({
    holding: { code: "002735", name: "王子新材", mode: "relay" },
    quote: { preClose: 10.0, open: 10.0, close: 10.1, high: 10.3, low: 9.95, amount: 0, vol: 0 },
    history: { ma5: 9.4, ma10: 9.0, prevLow: 9.0, prevWasLimitUp: true },
    session: { key: "late", label: "尾盘去留确认" },
  });
  assert.equal(late.level, "red");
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
