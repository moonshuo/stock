import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { getLimitRatioPct, isPriceLimitUp } from "./sector-bull-bear.js";
import {
  listParquetFilesUpTo,
  queryBarsViaDuckDb,
  runMultiDayBuyBacktest,
} from "./first-board-buy-service.js";
import {
  analyzeIntradayExhaustion,
  detectMarketSession,
  evaluateHoldingExit,
} from "./exit-monitor-score.js";

const ROOT = process.cwd();
const INTRADAY_DIR = path.join(ROOT, "data", "intraday_5m");
const STRATEGY_MEMO = new Map();
const STRATEGY_MEMO_MAX = 16;

export const STRATEGY_BACKTEST_VERSION = "1.0";

function round(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function safeNum(v, fallback = null) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeDateStr(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return "";
}

function getBuyReasonSummary(sig) {
  const parts = [`${sig.grade}级 ${sig.totalScore}分`];
  if (Number.isFinite(Number(sig.openPct))) {
    parts.push(`竞价${Number(sig.openPct) >= 0 ? "+" : ""}${round(sig.openPct, 2)}%`);
  }
  parts.push(`空头${sig.bearScore ?? "-"}`);
  parts.push(`多头${sig.bullScore ?? "-"}`);
  parts.push(`自身${sig.selfScore ?? "-"}`);
  parts.push(`底子${sig.watchBaseScore ?? Math.round((Number(sig.watchScore) || 0) * 0.2)}`);
  return parts.join(" · ");
}

function buildMinuteRowsFrom5m(bars = [], dayAmt = null) {
  if (!Array.isArray(bars) || !bars.length) return [];
  const rawList = [];
  let sumEstAmt = 0;
  for (const b of bars) {
    const tStr = String(b?.time || "");
    const m = /(\d{2}):(\d{2})/.exec(tStr);
    const time = m ? `${m[1]}${m[2]}` : tStr.replace(/\D/g, "").slice(-4);
    if (!time || time.length < 4 || time > "1500") continue;
    const op = safeNum(b.open, 0);
    const hi = safeNum(b.high, op);
    const lo = safeNum(b.low, op);
    const cl = safeNum(b.close, 0);
    const vol = Math.max(0, safeNum(b.volume, 0));
    if (!(cl > 0)) continue;
    const avgPx = (op + hi + lo + cl) / 4 || cl;
    const barAmtRaw = safeNum(b.amount, 0);
    const estAmt = barAmtRaw > 0 ? barAmtRaw : avgPx * vol * 100;
    sumEstAmt += estAmt;
    rawList.push({ time, open: op > 0 ? op : cl, high: hi > 0 ? hi : cl, low: lo > 0 ? lo : cl, price: cl, minVol: vol, rawAmt: estAmt });
  }
  if (!rawList.length) return [];
  const scale = Number(dayAmt) > 0 && sumEstAmt > 0 ? Number(dayAmt) / sumEstAmt : 1;
  let cumVol = 0;
  let cumAmt = 0;
  return rawList.map((r) => {
    const minAmt = r.rawAmt * scale;
    cumVol += r.minVol;
    cumAmt += minAmt;
    return {
      time: r.time,
      open: r.open,
      high: r.high,
      low: r.low,
      price: r.price,
      minVol: r.minVol,
      minAmt,
      cumVol,
      cumAmt,
    };
  });
}

function computeHistoryFromBars(allBarsForCode = [], beforeDateStr = "", code = "", name = "") {
  const beforeCompact = String(beforeDateStr || "").replace(/-/g, "");
  const hist = (allBarsForCode || [])
    .filter((b) => String(b.date).replace(/-/g, "") < beforeCompact)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!hist.length) return null;
  const last = hist.at(-1);
  const closes = hist.map((b) => Number(b.close)).filter((v) => Number.isFinite(v) && v > 0);
  const ma5 = closes.length >= 5 ? closes.slice(-5).reduce((s, v) => s + v, 0) / 5 : null;
  const ma10 = closes.length >= 10 ? closes.slice(-10).reduce((s, v) => s + v, 0) / 10 : null;
  const limitRatio = getLimitRatioPct(code, name);
  const prevClose = Number(last.close);
  const prevPreClose = Number(last.preClose);
  return {
    date: normalizeDateStr(last.date),
    prevClose,
    prevLow: Number(last.low) > 0 ? Number(last.low) : null,
    prevHigh: Number(last.high) > 0 ? Number(last.high) : null,
    prevVol: Number(last.vol) > 0 ? Number(last.vol) : null,
    prevAmt: Number(last.amt) > 0 ? Number(last.amt) : null,
    prevWasLimitUp: prevClose > 0 && prevPreClose > 0 ? isPriceLimitUp(prevClose, prevPreClose, limitRatio) : false,
    ma5,
    ma10,
  };
}

function countTradingDaysBetween(tradingDates, buyDate, sellDate) {
  const bi = tradingDates.indexOf(buyDate);
  const si = tradingDates.indexOf(sellDate);
  if (bi >= 0 && si >= bi) return si - bi;
  return 1;
}

/**
 * 纯函数：组合级回测模拟引擎（可单独单元测试）
 * - 默认：初始资金 100,000，每次买入总权益 1/4 仓位（按 100 股向下取整），
 *   仅在竞价 S 级买入，双边万分之一手续费，严格 A 股 T+1，
 *   卖出遵循 v2.0 规则（09:25 竞价不及预期全清 / 首次上攻衰竭减半 / 二次衰竭全清 / 尾盘未封板全清）。
 */
export function simulatePortfolioBacktest({
  tradingDates = [],
  buySignalsByDate = new Map(),
  dailyBarsByDate = new Map(), // date -> Map<code, {open,high,low,close,preClose,vol,amt}>
  allBarsByCode = new Map(),   // code -> Array<{date,open,high,low,close,preClose,vol,amt}>
  intraday5mByDateCode = new Map(), // `${date}:${code}` -> bars[]
  peersByBuyDateCode = new Map(),   // `${buyDate}:${code}` -> { topBulls: [{code,name,yesterdayScore}], topBears: [...] }
  config = {},
}) {
  const initialCapital = Math.max(1000, Number(config.initialCapital) || 100000);
  const positionFraction = Math.min(1, Math.max(0.05, Number(config.positionFraction) || 0.25));
  const minGrade = config.minGrade === "A" ? "A" : "S";
  const feeRate = Math.max(0, Number.isFinite(Number(config.feeRate)) ? Number(config.feeRate) : 0.0001);
  const firstExhaustionSellRatio = Math.min(1, Math.max(0.1, Number(config.firstExhaustionSellRatio) || 0.5));
  const stopLossPct = Number.isFinite(Number(config.stopLossPct)) ? -Math.abs(Number(config.stopLossPct)) : -5.0;

  let cash = initialCapital;
  let totalFees = 0;
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;
  let prevEquity = initialCapital;
  let intraday5mSellCount = 0;
  let dailyFallbackSellCount = 0;

  const positions = new Map();
  const trades = [];
  const dailyLogs = [];
  const equityCurve = [];

  const getDayBar = (date, code) => dailyBarsByDate.get(date)?.get(normalizeCode(code)) || null;

  const buildPeersSnapshot = (pos, date, useOpenOnly = false) => {
    const peerInfo = peersByBuyDateCode.get(`${pos.buyDate}:${pos.code}`);
    if (!peerInfo) {
      return { groups: pos.sectorGroups || [], poolSize: 0, topBulls: [], topBears: [] };
    }
    const mapList = (list) =>
      (list || []).map((p) => {
        const pCode = normalizeCode(p.code);
        const pb = getDayBar(date, pCode);
        const openPct = pb && pb.preClose > 0 && pb.open > 0 ? ((pb.open - pb.preClose) / pb.preClose) * 100 : null;
        const closePct = pb && pb.preClose > 0 && pb.close > 0 ? ((pb.close - pb.preClose) / pb.preClose) * 100 : null;
        return {
          code: pCode,
          name: p.name || pCode,
          yesterdayScore: Number(p.yesterdayScore) || 0,
          openPct: openPct !== null ? round(openPct, 2) : null,
          pct: useOpenOnly ? (openPct !== null ? round(openPct, 2) : null) : (closePct !== null ? round(closePct, 2) : openPct),
        };
      });
    return {
      groups: pos.sectorGroups || [],
      poolSize: 0,
      topBulls: mapList(peerInfo.topBulls),
      topBears: mapList(peerInfo.topBears),
    };
  };

  const executeSell = ({ pos, date, time, sellPrice, sellShares, sellType, reasons, dataGranularity, sellEvents }) => {
    const qty = Math.min(pos.shares, Math.max(0, Math.floor(sellShares / 100) * 100 || pos.shares));
    if (qty <= 0 || !(sellPrice > 0)) return false;

    const grossProceeds = qty * sellPrice;
    const sellFee = grossProceeds * feeRate;
    const allocBuyFee = pos.initialShares > 0 ? (pos.buyFee * qty) / pos.initialShares : 0;
    const buyCostSlice = qty * pos.costPrice;
    const netPnl = grossProceeds - sellFee - buyCostSlice - allocBuyFee;
    const costWithFee = buyCostSlice + allocBuyFee;
    const netPnlPct = costWithFee > 0 ? (netPnl / costWithFee) * 100 : 0;

    cash += grossProceeds - sellFee;
    totalFees += sellFee;
    pos.shares -= qty;
    if (dataGranularity === "5m") intraday5mSellCount += 1;
    else dailyFallbackSellCount += 1;

    const reasonTexts = (reasons || []).map((r) => `[${r.tag}] ${r.text}`);
    const event = {
      code: pos.code,
      name: pos.name,
      buyDate: pos.buyDate,
      sellDate: date,
      time,
      holdingDays: countTradingDaysBetween(tradingDates, pos.buyDate, date),
      sellType,
      price: round(sellPrice, 2),
      buyPrice: round(pos.costPrice, 2),
      shares: qty,
      amount: round(grossProceeds, 2),
      fee: round(sellFee, 2),
      buyFeeAlloc: round(allocBuyFee, 2),
      netPnl: round(netPnl, 2),
      netPnlPct: round(netPnlPct, 2),
      dataGranularity,
      reasons: reasons || [],
      reasonSummary: reasonTexts.join("；") || sellType,
      buyReasonSummary: pos.buyReasonSummary,
    };
    sellEvents.push(event);
    trades.push(event);
    if (pos.shares <= 0) {
      positions.delete(pos.code);
    }
    return true;
  };

  for (const today of tradingDates) {
    const buyEvents = [];
    const sellEvents = [];
    const skippedBuys = [];
    const ymd = today.replace(/-/g, "");

    // ========== Phase 1: 09:25 竞价卖出（仅针对昨日及更早买入的 T+1 可卖持仓） ==========
    for (const pos of [...positions.values()]) {
      if (pos.buyDate >= today) continue;
      const bar = getDayBar(today, pos.code);
      if (!bar || !(bar.open > 0) || !(bar.preClose > 0)) continue;
      const history = computeHistoryFromBars(allBarsByCode.get(pos.code), today, pos.code, pos.name);
      const limitRatio = getLimitRatioPct(pos.code, pos.name);
      const openPct = ((bar.open - bar.preClose) / bar.preClose) * 100;
      const auctionQuote = {
        code: pos.code,
        name: pos.name,
        open: bar.open,
        preClose: bar.preClose,
        close: bar.open,
        high: bar.open,
        low: bar.open,
        vol: 0,
        amount: 0,
        openPct,
        pct: openPct,
        limitRatio,
      };
      const peers = buildPeersSnapshot(pos, today, true);
      const res = evaluateHoldingExit({
        holding: { code: pos.code, name: pos.name, costPrice: pos.costPrice, mode: "relay", stopLossPct },
        quote: auctionQuote,
        history,
        peers,
        session: { key: "auction", label: "09:25 竞价定盘" },
        intraday: null,
      });
      if (res.level === "red") {
        const has5m = (intraday5mByDateCode.get(`${today}:${pos.code}`) || []).length >= 4;
        executeSell({
          pos,
          date: today,
          time: "09:25",
          sellPrice: bar.open,
          sellShares: pos.shares,
          sellType: "竞价清仓",
          reasons: res.reasons,
          dataGranularity: has5m ? "5m" : "daily",
          sellEvents,
        });
      }
    }

    // ========== Phase 2: 09:25 竞价买入（严格按等级过滤） ==========
    const daySignals = (buySignalsByDate.get(today) || [])
      .filter((s) => s && s.eligible && (minGrade === "S" ? s.grade === "S" : (s.grade === "S" || s.grade === "A")))
      .sort((a, b) => (Number(b.totalScore) || 0) - (Number(a.totalScore) || 0));

    let marketValAtOpen = 0;
    for (const pos of positions.values()) {
      const b = getDayBar(today, pos.code);
      marketValAtOpen += pos.shares * (b?.open > 0 ? b.open : pos.costPrice);
    }
    const equityAtOpen = cash + marketValAtOpen;
    const targetBudget = equityAtOpen * positionFraction;

    for (const sig of daySignals) {
      const code = normalizeCode(sig.code);
      if (positions.has(code)) {
        skippedBuys.push({ code, name: sig.name, grade: sig.grade, totalScore: sig.totalScore, reason: "已持有该股，跳过重复买入" });
        continue;
      }
      const bar = getDayBar(today, code);
      const buyPrice = safeNum(sig.openPrice, null) || safeNum(bar?.open, null);
      if (!(buyPrice > 0)) {
        skippedBuys.push({ code, name: sig.name, grade: sig.grade, totalScore: sig.totalScore, reason: "缺失当日开盘价，跳过" });
        continue;
      }
      const budget = Math.min(cash, targetBudget);
      const shares = Math.floor(budget / (buyPrice * (1 + feeRate)) / 100) * 100;
      if (shares < 100) {
        skippedBuys.push({
          code,
          name: sig.name,
          grade: sig.grade,
          totalScore: sig.totalScore,
          reason: `可用现金不足购买 100 股（可用 ¥${round(cash, 0)}，买价 ¥${round(buyPrice, 2)}）`,
        });
        continue;
      }

      const buyCost = shares * buyPrice;
      const buyFee = buyCost * feeRate;
      cash -= buyCost + buyFee;
      totalFees += buyFee;

      const buyReasonSummary = getBuyReasonSummary(sig);
      const buyEvent = {
        code,
        name: sig.name,
        date: today,
        time: "09:25",
        grade: sig.grade,
        gradeLabel: sig.gradeLabel || "强共振买点",
        totalScore: sig.totalScore,
        watchScore: sig.watchScore,
        watchBaseScore: sig.watchBaseScore ?? Math.round((Number(sig.watchScore) || 0) * 0.2),
        bearScore: sig.bearScore,
        bearDetail: sig.bearDetail || "",
        bullScore: sig.bullScore,
        bullDetail: sig.bullDetail || "",
        selfScore: sig.selfScore,
        selfDetail: sig.selfDetail || "",
        openPct: sig.openPct,
        price: round(buyPrice, 2),
        shares,
        amount: round(buyCost, 2),
        fee: round(buyFee, 2),
        topics: sig.topics || [],
        sectorHint: sig.sectorHint || "",
        topBulls: sig.topBulls || [],
        topBears: sig.topBears || [],
        reasonSummary: buyReasonSummary,
      };
      buyEvents.push(buyEvent);
      positions.set(code, {
        code,
        name: sig.name,
        shares,
        initialShares: shares,
        costPrice: buyPrice,
        buyDate: today,
        buyAmount: buyCost,
        buyFee,
        buyReasonSummary,
        buyDetail: buyEvent,
        partialSold: false,
        sectorGroups: (sig.sectorGroups || []).map((g) => (typeof g === "string" ? { label: g } : g)),
      });
    }

    // ========== Phase 3: 盘中 5 分钟回放与尾盘卖出（严格 T+1：pos.buyDate < today） ==========
    for (const pos of [...positions.values()]) {
      if (pos.buyDate >= today) continue;
      const bar = getDayBar(today, pos.code);
      if (!bar || !(bar.close > 0) || !(bar.preClose > 0)) continue;
      const history = computeHistoryFromBars(allBarsByCode.get(pos.code), today, pos.code, pos.name);
      const limitRatio = getLimitRatioPct(pos.code, pos.name);
      const peers = buildPeersSnapshot(pos, today, false);
      const stopPrice = pos.costPrice * (1 + stopLossPct / 100);
      const raw5m = intraday5mByDateCode.get(`${today}:${pos.code}`);

      if (Array.isArray(raw5m) && raw5m.length >= 4) {
        const rows5m = buildMinuteRowsFrom5m(raw5m, bar.amt);
        let dayHigh = bar.open;
        let dayLow = bar.open;
        let soldAll = false;

        for (let i = 0; i < rows5m.length; i += 1) {
          const r = rows5m[i];
          if (r.high > dayHigh) dayHigh = r.high;
          if (r.low < dayLow) dayLow = r.low;
          const intraday = analyzeIntradayExhaustion(rows5m.slice(0, i + 1), {
            preClose: bar.preClose,
            limitRatio,
            prevAmt: history?.prevAmt ?? null,
            barIntervalMinutes: 5,
          });
          const session = detectMarketSession(`${ymd}${r.time}00`, false);
          const pctNow = ((r.price - bar.preClose) / bar.preClose) * 100;
          const openPct = ((bar.open - bar.preClose) / bar.preClose) * 100;
          const runningQuote = {
            code: pos.code,
            name: pos.name,
            open: bar.open,
            preClose: bar.preClose,
            close: r.price,
            high: dayHigh,
            low: dayLow,
            vol: r.cumVol,
            amount: r.cumAmt,
            openPct,
            pct: pctNow,
            limitRatio,
          };
          const res = evaluateHoldingExit({
            holding: { code: pos.code, name: pos.name, costPrice: pos.costPrice, mode: "relay", stopLossPct },
            quote: runningQuote,
            history,
            peers,
            session,
            intraday,
          });

          const hhmm = `${r.time.slice(0, 2)}:${r.time.slice(2, 4)}`;
          if (res.level === "red") {
            const hitStop = res.reasons.some((x) => x.tag === "止损");
            const execPx = hitStop && r.low <= stopPrice ? Math.min(r.price, stopPrice) : r.price;
            executeSell({
              pos,
              date: today,
              time: hhmm,
              sellPrice: execPx,
              sellShares: pos.shares,
              sellType: "全部清仓",
              reasons: res.reasons,
              dataGranularity: "5m",
              sellEvents,
            });
            soldAll = true;
            break;
          }
          if (res.level === "orange" && res.metrics.exhaustionCount === 1 && !pos.partialSold) {
            const targetShares = pos.shares <= 100
              ? pos.shares
              : Math.max(100, Math.floor((pos.shares * firstExhaustionSellRatio) / 100) * 100);
            executeSell({
              pos,
              date: today,
              time: hhmm,
              sellPrice: r.price,
              sellShares: targetShares,
              sellType: targetShares >= pos.shares ? "全部清仓" : "首次衰竭减仓",
              reasons: res.reasons,
              dataGranularity: "5m",
              sellEvents,
            });
            pos.partialSold = true;
            if (!positions.has(pos.code)) {
              soldAll = true;
              break;
            }
          }
        }

        // 收盘兜底：若最终仍持有但未封死涨停，尾盘 15:00 全清
        if (!soldAll && positions.has(pos.code)) {
          const isLimitUpClose = isPriceLimitUp(bar.close, bar.preClose, limitRatio);
          if (!isLimitUpClose) {
            const closePct = ((bar.close - bar.preClose) / bar.preClose) * 100;
            executeSell({
              pos,
              date: today,
              time: "15:00",
              sellPrice: bar.close,
              sellShares: pos.shares,
              sellType: "尾盘清仓",
              reasons: [{ level: "red", tag: "尾盘", text: `当日未封死涨停（现 ${closePct >= 0 ? "+" : ""}${round(closePct, 2)}%），按短线纪律尾盘全部清仓` }],
              dataGranularity: "5m",
              sellEvents,
            });
          }
        }
      } else {
        // 无 5 分钟分时数据 -> 按日线收盘回退（仅做封板持有 / 硬止损 / 未封板尾盘全清）
        const openPct = ((bar.open - bar.preClose) / bar.preClose) * 100;
        const pct = ((bar.close - bar.preClose) / bar.preClose) * 100;
        const dailyQuote = {
          code: pos.code,
          name: pos.name,
          open: bar.open,
          preClose: bar.preClose,
          close: bar.close,
          high: bar.high,
          low: bar.low,
          vol: bar.vol,
          amount: bar.amt,
          openPct,
          pct,
          limitRatio,
        };
        const res = evaluateHoldingExit({
          holding: { code: pos.code, name: pos.name, costPrice: pos.costPrice, mode: "relay", stopLossPct },
          quote: dailyQuote,
          history,
          peers,
          session: { key: "post", label: "收盘复盘" },
          intraday: null,
        });
        if (res.level === "red") {
          const hitStopByLow = bar.low > 0 && bar.low <= stopPrice && !isPriceLimitUp(bar.close, bar.preClose, limitRatio);
          const execPx = res.reasons.some((x) => x.tag === "止损") && hitStopByLow
            ? Math.min(bar.close, stopPrice)
            : bar.close;
          executeSell({
            pos,
            date: today,
            time: "15:00",
            sellPrice: execPx,
            sellShares: pos.shares,
            sellType: "全部清仓",
            reasons: res.reasons,
            dataGranularity: "daily",
            sellEvents,
          });
        }
      }
    }

    // ========== Phase 4: 收盘按市值估值 ==========
    let marketValue = 0;
    const endHoldings = [];
    for (const pos of positions.values()) {
      const bar = getDayBar(today, pos.code);
      const markPrice = bar?.close > 0 ? bar.close : pos.costPrice;
      const val = pos.shares * markPrice;
      marketValue += val;
      const unRealizedPnl = (markPrice - pos.costPrice) * pos.shares;
      const unRealizedPct = pos.costPrice > 0 ? ((markPrice - pos.costPrice) / pos.costPrice) * 100 : 0;
      endHoldings.push({
        code: pos.code,
        name: pos.name,
        buyDate: pos.buyDate,
        shares: pos.shares,
        costPrice: round(pos.costPrice, 2),
        markPrice: round(markPrice, 2),
        marketValue: round(val, 2),
        unrealizedPnl: round(unRealizedPnl, 2),
        unrealizedPct: round(unRealizedPct, 2),
        partialSold: pos.partialSold,
      });
    }

    const totalEquity = cash + marketValue;
    const dayPnl = totalEquity - prevEquity;
    const cumReturnPct = ((totalEquity - initialCapital) / initialCapital) * 100;
    if (totalEquity > peakEquity) peakEquity = totalEquity;
    const drawdownPct = peakEquity > 0 ? ((totalEquity - peakEquity) / peakEquity) * 100 : 0;
    if (drawdownPct < maxDrawdownPct) maxDrawdownPct = drawdownPct;
    prevEquity = totalEquity;

    equityCurve.push({
      date: today,
      totalEquity: round(totalEquity, 2),
      cash: round(cash, 2),
      marketValue: round(marketValue, 2),
      dayPnl: round(dayPnl, 2),
      cumReturnPct: round(cumReturnPct, 2),
      drawdownPct: round(drawdownPct, 2),
      holdingsCount: endHoldings.length,
      buyCount: buyEvents.length,
      sellCount: sellEvents.length,
    });

    dailyLogs.push({
      date: today,
      buyEvents,
      sellEvents,
      skippedBuys,
      endHoldings,
      cash: round(cash, 2),
      marketValue: round(marketValue, 2),
      totalEquity: round(totalEquity, 2),
      dayPnl: round(dayPnl, 2),
      cumReturnPct: round(cumReturnPct, 2),
    });
  }

  // ========== 汇总统计 ==========
  const finalEquity = equityCurve.at(-1)?.totalEquity ?? initialCapital;
  const totalPnl = finalEquity - initialCapital;
  const totalReturnPct = (totalPnl / initialCapital) * 100;

  const wins = trades.filter((t) => (t.netPnl ?? 0) > 0);
  const losses = trades.filter((t) => (t.netPnl ?? 0) <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor = grossLoss > 0 ? round(grossWin / grossLoss, 2) : (grossWin > 0 ? 99.9 : null);
  const avgWinPct = wins.length ? round(wins.reduce((s, t) => s + t.netPnlPct, 0) / wins.length, 2) : null;
  const avgLossPct = losses.length ? round(losses.reduce((s, t) => s + t.netPnlPct, 0) / losses.length, 2) : null;
  const winRatePct = trades.length ? round((wins.length / trades.length) * 100, 1) : null;

  const lastDate = tradingDates.at(-1) || "";
  const openPositions = [...positions.values()].map((pos) => {
    const bar = getDayBar(lastDate, pos.code);
    const markPrice = bar?.close > 0 ? bar.close : pos.costPrice;
    const unrealizedPnl = (markPrice - pos.costPrice) * pos.shares;
    const unrealizedPct = pos.costPrice > 0 ? ((markPrice - pos.costPrice) / pos.costPrice) * 100 : 0;
    return {
      code: pos.code,
      name: pos.name,
      buyDate: pos.buyDate,
      shares: pos.shares,
      costPrice: round(pos.costPrice, 2),
      markPrice: round(markPrice, 2),
      marketValue: round(pos.shares * markPrice, 2),
      unrealizedPnl: round(unrealizedPnl, 2),
      unrealizedPct: round(unrealizedPct, 2),
      partialSold: pos.partialSold,
      buyReasonSummary: pos.buyReasonSummary,
    };
  });

  const totalBuyCount = dailyLogs.reduce((s, d) => s + d.buyEvents.length, 0);

  return {
    config: {
      initialCapital,
      positionFraction,
      minGrade,
      feeRate,
      firstExhaustionSellRatio,
      stopLossPct,
    },
    summary: {
      initialCapital: round(initialCapital, 2),
      finalEquity: round(finalEquity, 2),
      totalPnl: round(totalPnl, 2),
      totalReturnPct: round(totalReturnPct, 2),
      maxDrawdownPct: round(maxDrawdownPct, 2),
      totalBuyCount,
      totalSellCount: trades.length,
      closedTradeCount: trades.length,
      winCount: wins.length,
      lossCount: losses.length,
      winRatePct,
      avgWinPct,
      avgLossPct,
      profitFactor,
      totalFees: round(totalFees, 2),
      intraday5mSellCount,
      dailyFallbackSellCount,
      openPositionsCount: openPositions.length,
    },
    equityCurve,
    dailyLogs,
    trades,
    openPositions,
  };
}

function loadLocal5mBars(dateStr, code) {
  try {
    const p = path.join(INTRADAY_DIR, dateStr, `${normalizeCode(code)}.json`);
    if (!existsSync(p)) return null;
    const raw = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(raw?.bars) && raw.bars.length > 0 ? raw.bars : null;
  } catch {
    return null;
  }
}

export async function runStrategyBacktest({
  startDateParam = "",
  endDateParam = "",
  days = 22,
  initialCapital = 100000,
  positionFraction = 0.25,
  minGrade = "S",
  feeRate = 0.0001,
  firstExhaustionSellRatio = 0.5,
} = {}) {
  const safeInit = Math.max(1000, Math.min(100_000_000, Number(initialCapital) || 100000));
  const safePosFrac = Math.min(1, Math.max(0.05, Number(positionFraction) || 0.25));
  const safeMinGrade = minGrade === "A" ? "A" : "S";
  const safeFeeRate = Math.max(0, Math.min(0.01, Number.isFinite(Number(feeRate)) ? Number(feeRate) : 0.0001));
  const safePartial = Math.min(1, Math.max(0.1, Number(firstExhaustionSellRatio) || 0.5));

  const bt = await runMultiDayBuyBacktest({
    startDateParam,
    endDateParam,
    days,
    includeAllWatch: false,
    skipAutoAiClassify: false,
  });

  const allParquets = await listParquetFilesUpTo(bt.endDate, 1000);
  const latestPq = allParquets.at(-1);
  let latestSig = "0";
  try {
    const st = statSync(latestPq.path);
    latestSig = `${st.size}:${st.mtimeMs}`;
  } catch {}

  const memoKey = `${STRATEGY_BACKTEST_VERSION}|${bt.startDate}|${bt.endDate}|${safeInit}|${safePosFrac}|${safeMinGrade}|${safeFeeRate}|${safePartial}|${latestSig}`;
  const cached = STRATEGY_MEMO.get(memoKey);
  if (cached) {
    STRATEGY_MEMO.delete(memoKey);
    STRATEGY_MEMO.set(memoKey, cached);
    return cached;
  }

  const tradingFiles = allParquets.filter((p) => p.date >= bt.startDate && p.date <= bt.endDate);
  const tradingDates = tradingFiles.map((p) => p.date);
  const startIdxInAll = allParquets.findIndex((p) => p.date === bt.startDate);
  const histStartIdx = Math.max(0, startIdxInAll - 16);
  const queryFiles = allParquets.slice(histStartIdx);

  // 分组买入信号 & 收集需要拉取日K/5分钟的股票和标杆代码
  const buySignalsByDate = new Map();
  const peersByBuyDateCode = new Map();
  const targetCodes = new Set();
  const allNeedCodes = new Set();

  for (const r of bt.records || []) {
    if (!r || !r.eligible) continue;
    const matchGrade = safeMinGrade === "S" ? r.grade === "S" : (r.grade === "S" || r.grade === "A");
    if (!matchGrade) continue;
    const code = normalizeCode(r.code);
    if (!buySignalsByDate.has(r.signalDate)) buySignalsByDate.set(r.signalDate, []);
    buySignalsByDate.get(r.signalDate).push(r);
    targetCodes.add(code);
    allNeedCodes.add(code);
    const bulls = Array.isArray(r.topBulls) ? r.topBulls : [];
    const bears = Array.isArray(r.topBears) ? r.topBears : [];
    peersByBuyDateCode.set(`${r.signalDate}:${code}`, { topBulls: bulls, topBears: bears });
    for (const p of bulls) allNeedCodes.add(normalizeCode(p.code));
    for (const p of bears) allNeedCodes.add(normalizeCode(p.code));
  }

  const allBarsByCode = allNeedCodes.size
    ? await queryBarsViaDuckDb(queryFiles.map((f) => f.path), [...allNeedCodes])
    : new Map();

  // 构建 date -> Map<code, bar>
  const dailyBarsByDate = new Map();
  for (const d of tradingDates) dailyBarsByDate.set(d, new Map());
  for (const [code, rows] of allBarsByCode.entries()) {
    for (const r of rows) {
      const dStr = normalizeDateStr(r.date);
      const m = dailyBarsByDate.get(dStr);
      if (m) m.set(code, r);
    }
  }

  // 加载买入日及之后交易日的本地 5 分钟 JSON（仅针对候选持仓股）
  const intraday5mByDateCode = new Map();
  const firstBuyDateByCode = new Map();
  for (const [d, list] of buySignalsByDate.entries()) {
    for (const sig of list) {
      const c = normalizeCode(sig.code);
      const prev = firstBuyDateByCode.get(c);
      if (!prev || d < prev) firstBuyDateByCode.set(c, d);
    }
  }
  for (const code of targetCodes) {
    const startD = firstBuyDateByCode.get(code) || bt.startDate;
    for (const d of tradingDates) {
      if (d <= startD) continue; // T+1: 只在买入日之后才需要 5m 卖出回放
      const bars = loadLocal5mBars(d, code);
      if (bars) intraday5mByDateCode.set(`${d}:${code}`, bars);
    }
  }

  const sim = simulatePortfolioBacktest({
    tradingDates,
    buySignalsByDate,
    dailyBarsByDate,
    allBarsByCode,
    intraday5mByDateCode,
    peersByBuyDateCode,
    config: {
      initialCapital: safeInit,
      positionFraction: safePosFrac,
      minGrade: safeMinGrade,
      feeRate: safeFeeRate,
      firstExhaustionSellRatio: safePartial,
    },
  });

  const payload = {
    version: STRATEGY_BACKTEST_VERSION,
    startDate: bt.startDate,
    endDate: bt.endDate,
    days: tradingDates.length,
    availableMinDate: bt.availableMinDate,
    availableMaxDate: bt.availableMaxDate,
    clamped: bt.clamped,
    maxTradingDays: bt.maxTradingDays,
    signalCandidateCount: bt.records?.length || 0,
    qualifyingSignalCount: [...buySignalsByDate.values()].reduce((s, l) => s + l.length, 0),
    aiAutoSummary: bt.aiAutoSummary || null,
    ...sim,
  };

  if (STRATEGY_MEMO.size >= STRATEGY_MEMO_MAX) {
    const firstKey = STRATEGY_MEMO.keys().next().value;
    STRATEGY_MEMO.delete(firstKey);
  }
  STRATEGY_MEMO.set(memoKey, payload);
  return payload;
}
