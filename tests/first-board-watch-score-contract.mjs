import assert from "node:assert/strict";
import { isMainBoardCode, normalizeDailyBars, scoreWatchCandidate } from "../lib/first-board-watch-score.js";

// 1. 主板识别
assert.equal(isMainBoardCode("002368"), true);
assert.equal(isMainBoardCode("600198"), true);
assert.equal(isMainBoardCode("300750"), false);
assert.equal(isMainBoardCode("688981"), false);
assert.equal(isMainBoardCode("830799"), false);

// 2. 成交量单位归一化（手 vs 股）
const mixedBars = [
  { date: "2026-10-01", open: 10, high: 10.5, low: 9.8, close: 10.2, preClose: 10, vol: 10000, amt: 10200000 }, // 手 -> 1,000,000 股
  { date: "2026-10-02", open: 10.2, high: 10.6, low: 10.0, close: 10.4, preClose: 10.2, vol: 1200000, amt: 12480000 }, // 股
  { date: "2026-10-03", open: 10.4, high: 10.8, low: 10.2, close: 10.5, preClose: 10.4, vol: 1100000, amt: 0 }, // 无成交额，按股保留
];
const norm = normalizeDailyBars(mixedBars, 1e8);
assert.equal(norm[0].vol, 1_000_000);
assert.equal(norm[1].vol, 1_200_000);
assert.equal(norm[2].vol, 1_100_000);
assert.ok(Math.abs(norm[1].turnoverPct - 1.2) < 0.01);

// 构造 60 日形态 B 样本（前期下跌 -> 首板激活 -> 整理 8 天 -> 今日首板突破）
function buildPatternB({ highGainPre = false } = {}) {
  const rows = [];
  let price = 14;
  for (let i = 0; i < 60; i += 1) {
    const d = new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10);
    let pre = price;
    let close = pre;
    let vol = 1_000_000;
    if (i < 35) {
      close = pre * 0.99;
      vol = 900_000;
    } else if (i < 50) {
      close = highGainPre ? pre * 1.03 : pre * 1.005;
      vol = 1_300_000;
    } else if (i === 50) {
      // 首板激活
      close = Number((pre * 1.1).toFixed(2));
      vol = 2_400_000;
    } else if (i < 59) {
      // 横盘整理
      close = i % 2 === 0 ? pre * 0.995 : pre * 1.008;
      vol = 1_600_000;
    } else {
      // 今日首板突破
      close = Number((pre * 1.1).toFixed(2));
      vol = 3_100_000;
    }
    const open = i === 59 ? pre * 1.01 : pre;
    const high = Math.max(open, close);
    const low = Math.min(open, close);
    rows.push({ date: d, open, high, low, close, preClose: pre, vol, amt: vol * close });
    price = close;
  }
  return normalizeDailyBars(rows, 8e8);
}

// 3. 形态 B 高分入选
const resB = scoreWatchCandidate({
  code: "002368",
  name: "测试股份",
  bars: buildPatternB(),
  circMvYi: 100,
  sectorAssist: { maxGroupLimitUps: 3, label: "题材测试" },
});
assert.equal(resB.eligible, true);
assert.equal(resB.patternType, "B");
assert.ok(resB.totalScore >= 80, `形态B应达到A级，实际=${resB.totalScore}`);

// 4. 流通市值边界过滤
const resSmallMv = scoreWatchCandidate({ code: "002368", name: "测试", bars: buildPatternB(), circMvYi: 20 });
assert.equal(resSmallMv.eligible, false);
assert.match(resSmallMv.filterReason, /25~300/);
const res28Mv = scoreWatchCandidate({ code: "001257", name: "盛龙股份", bars: buildPatternB(), circMvYi: 28.5 });
assert.equal(res28Mv.eligible, true, "28.5 亿应满足 25~300 亿门槛");

const resBigMv = scoreWatchCandidate({ code: "002368", name: "测试", bars: buildPatternB(), circMvYi: 350 });
assert.equal(resBigMv.eligible, false);

// 5. 确认未启用“排除高位加速股”硬性淘汰门槛
const resHigh = scoreWatchCandidate({ code: "002368", name: "测试", bars: buildPatternB({ highGainPre: true }), circMvYi: 100 });
assert.equal(resHigh.eligible, true, "不应按近20日涨幅/60日低点涨幅硬性淘汰");

// 6. 一字板扣分
const oneWordBars = buildPatternB();
const last = oneWordBars.at(-1);
last.open = last.close;
last.low = last.close;
last.high = last.close;
const resOneWord = scoreWatchCandidate({ code: "002368", name: "测试", bars: oneWordBars, circMvYi: 100 });
assert.ok(resOneWord.penalties.some((p) => p.key === "one_word"));

console.log("first-board watch score contract passed");
