import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { getLimitRatioPct, isPriceLimitUp } from "./sector-bull-bear.js";

export const EXIT_MONITOR_VERSION = "2.0";

function round(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/**
 * 识别当前所处交易时段（CST）。
 * 返回：{ key: "auction" | "early" | "midday" | "late" | "post", label }
 */
export function detectMarketSession(quoteTimeOrNow = null, isHistorical = false) {
  if (isHistorical) return { key: "post", label: "历史复盘（收盘）" };

  let hh = null;
  let mm = null;
  const raw = String(quoteTimeOrNow || "").trim();
  const stampMatch = /(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(raw);
  const timeMatch = /(\d{1,2}):(\d{2})/.exec(raw);
  if (stampMatch) {
    hh = Number(stampMatch[4]);
    mm = Number(stampMatch[5]);
  } else if (timeMatch) {
    hh = Number(timeMatch[1]);
    mm = Number(timeMatch[2]);
  } else {
    const d = quoteTimeOrNow instanceof Date ? quoteTimeOrNow : new Date();
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(d)
        .filter((p) => p.type !== "literal")
        .map((p) => [p.type, p.value]),
    );
    hh = Number(parts.hour);
    mm = Number(parts.minute);
  }

  if (!Number.isFinite(hh) || !Number.isFinite(mm)) {
    return { key: "midday", label: "盘中监控" };
  }
  const mins = hh * 60 + mm;
  if (mins < 9 * 60 + 30) return { key: "auction", label: "09:25 竞价定盘" };
  if (mins <= 10 * 60 + 30) return { key: "early", label: "早盘黄金1小时" };
  if (mins < 14 * 60 + 30) return { key: "midday", label: "盘中持续监控" };
  if (mins < 15 * 60) return { key: "late", label: "尾盘去留确认" };
  return { key: "post", label: "收盘复盘" };
}

/**
 * 安全估算日内分时均价（VWAP），自动兼容成交量「手」与「股」量纲。
 */
export function estimateVwap(quote) {
  if (!quote) return null;
  const amount = Number(quote.amount ?? quote.amt);
  const vol = Number(quote.vol ?? quote.volume);
  const low = Number(quote.low);
  const high = Number(quote.high);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(vol) || vol <= 0) return null;
  if (!Number.isFinite(low) || low <= 0 || !Number.isFinite(high) || high <= 0) return null;

  const loBound = low * 0.9;
  const hiBound = high * 1.1;
  const raw = amount / vol;
  if (raw >= loBound && raw <= hiBound) return round(raw, 3);
  const perShare = amount / (vol * 100);
  if (perShare >= loBound && perShare <= hiBound) return round(perShare, 3);
  return null;
}

/**
 * 分析 1 分钟分时价量序列，识别：
 * - 实时分时均线（VWAP）及是否位于均线下方
 * - 炸板持续未回封分钟数（unsealedStreak）
 * - 10:15 之后连续跌破分时均线分钟数（belowVwapStreakAfter1015）
 * - 两波次「上攻衰竭」状态机（首次衰竭先走一部分 / 二次衰竭全清）
 */
export function analyzeIntradayExhaustion(minuteRows = [], { preClose, limitRatio = 10, prevAmt = null, barIntervalMinutes = 1 } = {}) {
  const pc = Number(preClose);
  if (!Array.isArray(minuteRows) || minuteRows.length === 0 || !Number.isFinite(pc) || pc <= 0) {
    return null;
  }
  const stepMins = Math.max(1, Number(barIntervalMinutes) || 1);
  const windowBars = Math.max(1, Math.round(3 / stepMins));

  let dayHigh = 0;
  let dayLow = Infinity;
  let touchedLimitUp = false;
  let unsealedStreak = 0;
  let belowVwapStreakAfter1015 = 0;
  let cumAmt = 0;
  let latestTime = null;
  let latestVwap = null;
  let latestBelowVwap = false;

  // 两波次上攻衰竭状态机
  let waveActive = true;
  let waveHigh = 0;
  let waveHighIdx = 0;
  let wavePeakMinAmt = 0;
  let lastExhaustionHigh = 0;
  const exhaustionEvents = [];

  for (let i = 0; i < minuteRows.length; i++) {
    const row = minuteRows[i];
    if (!row) continue;
    const rawTime = String(row.time || "").replace(/\D/g, "").slice(0, 4);
    const px = Number(row.price);
    const cv = Number(row.cumVol);
    const ca = Number(row.cumAmt);
    const ma = Number.isFinite(Number(row.minAmt)) ? Math.max(0, Number(row.minAmt)) : 0;
    if (!rawTime || rawTime.length < 4 || !Number.isFinite(px) || px <= 0) continue;

    latestTime = rawTime;
    if (px > dayHigh) dayHigh = px;
    if (px < dayLow) dayLow = px;
    if (Number.isFinite(ca) && ca > 0) cumAmt = ca;

    const vwap = Number.isFinite(ca) && ca > 0 && Number.isFinite(cv) && cv > 0
      ? estimateVwap({ amount: ca, vol: cv, low: dayLow, high: dayHigh })
      : null;
    latestVwap = vwap;
    const belowVwap = vwap !== null ? px < vwap * 0.999 : false;
    latestBelowVwap = belowVwap;

    const isSealedNow = isPriceLimitUp(px, pc, limitRatio);
    if (isSealedNow) {
      touchedLimitUp = true;
      unsealedStreak = 0;
    } else if (touchedLimitUp) {
      unsealedStreak += stepMins;
    }

    if (rawTime >= "1015") {
      if (belowVwap) belowVwapStreakAfter1015 += stepMins;
      else belowVwapStreakAfter1015 = 0;
    }

    const recentWindowStart = Math.max(0, i - (windowBars - 1));
    let recentMaxAmt = 0;
    let recentAmtSum = 0;
    let recentAmtCnt = 0;
    for (let j = recentWindowStart; j <= i; j++) {
      const jAmt = Number.isFinite(Number(minuteRows[j]?.minAmt)) ? Math.max(0, Number(minuteRows[j].minAmt)) : 0;
      if (jAmt > recentMaxAmt) recentMaxAmt = jAmt;
      recentAmtSum += jAmt;
      recentAmtCnt += 1;
    }
    const recent3Amt = recentAmtCnt > 0 ? recentAmtSum / recentAmtCnt : 0;

    if (!waveActive && px > lastExhaustionHigh * 1.005) {
      waveActive = true;
      waveHigh = px;
      waveHighIdx = i;
      wavePeakMinAmt = Math.max(ma, recentMaxAmt);
    } else if (waveActive && px > waveHigh) {
      waveHigh = px;
      waveHighIdx = i;
      wavePeakMinAmt = Math.max(wavePeakMinAmt, recentMaxAmt);
    }

    if (waveActive && !isSealedNow && rawTime >= "0936" && waveHigh > 0) {
      const pct = ((px - pc) / pc) * 100;
      const waveHighPct = ((waveHigh - pc) / pc) * 100;
      const ddFromWaveHigh = ((waveHigh - px) / pc) * 100;
      const minsSinceWaveHigh = (i - waveHighIdx) * stepMins;
      const amtFading = wavePeakMinAmt > 0 ? recent3Amt < wavePeakMinAmt * 0.60 : true;
      const amtRatioPrev = Number(prevAmt) > 0 && cumAmt > 0 ? cumAmt / Number(prevAmt) : null;

      const condHighStall =
        waveHighPct >= 7.0 &&
        minsSinceWaveHigh >= 5 &&
        ddFromWaveHigh >= 1.5 &&
        pct >= 3.5 &&
        amtFading;
      const condSurgeExhaust =
        waveHighPct >= 4.2 &&
        minsSinceWaveHigh >= 4 &&
        ddFromWaveHigh >= 1.2 &&
        pct >= 2.5 &&
        (amtRatioPrev === null || amtRatioPrev >= 0.45) &&
        amtFading;

      if (condHighStall || condSurgeExhaust) {
        exhaustionEvents.push({
          wave: exhaustionEvents.length + 1,
          time: `${rawTime.slice(0, 2)}:${rawTime.slice(2, 4)}`,
          rawTime,
          price: round(px, 2),
          pct: round(pct, 2),
          waveHigh: round(waveHigh, 2),
          waveHighPct: round(waveHighPct, 2),
          ddPct: round(ddFromWaveHigh, 2),
          minsSinceHigh: minsSinceWaveHigh,
          kind: condHighStall ? "high_stall" : "surge_exhaust",
        });
        waveActive = false;
        lastExhaustionHigh = Math.max(lastExhaustionHigh, waveHigh);
      }
    }
  }

  if (!latestTime) return null;

  return {
    latestTime,
    vwap: latestVwap,
    belowVwap: latestBelowVwap,
    dayHigh: round(dayHigh, 2),
    touchedLimitUp,
    unsealedStreak,
    belowVwapStreakAfter1015,
    cumAmt,
    amtRatioPrevDay: Number(prevAmt) > 0 && cumAmt > 0 ? round((cumAmt / Number(prevAmt)) * 100, 1) : null,
    exhaustionCount: exhaustionEvents.length,
    exhaustionEvents,
  };
}

function summarizePeers(peerList = []) {
  const valid = (peerList || []).filter((p) => !isStStockName(p?.name));
  const withPct = valid.filter((p) => Number.isFinite(Number(p?.pct)));
  const avgPct = withPct.length
    ? withPct.reduce((sum, p) => sum + Number(p.pct), 0) / withPct.length
    : null;
  const worstPct = withPct.length ? Math.min(...withPct.map((p) => Number(p.pct))) : null;
  return {
    count: valid.length,
    avgPct: avgPct !== null ? round(avgPct, 2) : null,
    worstPct: worstPct !== null ? round(worstPct, 2) : null,
  };
}

/**
 * 评估单只持仓股的 3 级清仓提醒（v2.0）：
 * - red: 立即清仓（竞价不及预期 / 二次上攻衰竭 / 炸板回封失败 / 10:15后破均线 / 尾盘未封板 / 硬止损）
 * - orange: 减仓 / 先走一部分（首次上攻衰竭 / 早盘分歧警戒 / 小幅低开 / 板块分歧）
 * - green: 持股格局
 */
export function evaluateHoldingExit({
  holding = {},
  quote = null,
  history = null,
  peers = null,
  riskEvents = [],
  session = { key: "post", label: "收盘复盘" },
  intraday = null,
}) {
  const code = normalizeCode(holding.code);
  const name = String(holding.name || quote?.name || code).trim();
  const mode = holding.mode === "trend" ? "trend" : "relay"; // relay: 短线接力 | trend: 趋势波段
  const costPrice = Number.isFinite(Number(holding.costPrice)) && Number(holding.costPrice) > 0
    ? Number(holding.costPrice)
    : null;
  const stopLossPct = Number.isFinite(Number(holding.stopLossPct))
    ? -Math.abs(Number(holding.stopLossPct))
    : -5.0;

  const limitRatio = Number(quote?.limitRatio) || getLimitRatioPct(code, name);
  const preClose = Number.isFinite(Number(quote?.preClose)) && Number(quote.preClose) > 0
    ? Number(quote.preClose)
    : Number.isFinite(Number(history?.prevClose)) && Number(history.prevClose) > 0
      ? Number(history.prevClose)
      : null;
  const open = Number.isFinite(Number(quote?.open)) && Number(quote.open) > 0 ? Number(quote.open) : null;
  const price = Number.isFinite(Number(quote?.close)) && Number(quote.close) > 0
    ? Number(quote.close)
    : open;
  const high = Number.isFinite(Number(quote?.high)) && Number(quote.high) > 0 ? Number(quote.high) : price;
  const low = Number.isFinite(Number(quote?.low)) && Number(quote.low) > 0 ? Number(quote.low) : price;

  const openPct = preClose && open ? ((open - preClose) / preClose) * 100 : (Number.isFinite(Number(quote?.openPct)) ? Number(quote.openPct) : null);
  const pct = preClose && price ? ((price - preClose) / preClose) * 100 : (Number.isFinite(Number(quote?.pct)) ? Number(quote.pct) : openPct);
  const highPct = preClose && high ? ((high - preClose) / preClose) * 100 : null;
  const pullbackFromHighPct = preClose && high && price && high > price
    ? ((high - price) / preClose) * 100
    : 0;

  const vwap = intraday?.vwap ?? estimateVwap(quote);
  const belowVwap = vwap !== null && price !== null ? price < vwap * 0.998 : false;
  const prevAmt = Number.isFinite(Number(history?.prevAmt)) && Number(history.prevAmt) > 0
    ? Number(history.prevAmt)
    : null;
  const quoteAmt = Number.isFinite(Number(quote?.amount)) && Number(quote.amount) > 0
    ? Number(quote.amount)
    : null;
  const amtRatioPrevDay = intraday?.amtRatioPrevDay ?? (
    prevAmt !== null && quoteAmt !== null ? round((quoteAmt / prevAmt) * 100, 1) : null
  );

  const pnlPct = costPrice !== null && price !== null ? ((price - costPrice) / costPrice) * 100 : null;

  const ma5 = Number.isFinite(Number(history?.ma5)) && Number(history.ma5) > 0 ? Number(history.ma5) : null;
  const ma10 = Number.isFinite(Number(history?.ma10)) && Number(history.ma10) > 0 ? Number(history.ma10) : null;
  const prevLow = Number.isFinite(Number(history?.prevLow)) && Number(history.prevLow) > 0 ? Number(history.prevLow) : null;
  const prevWasLimitUp = Boolean(history?.prevWasLimitUp);
  const belowMa5 = ma5 !== null && price !== null ? price < ma5 * 0.997 : false;
  const belowMa10 = ma10 !== null && price !== null ? price < ma10 * 0.997 : false;

  const isLimitUpNow = preClose && price ? isPriceLimitUp(price, preClose, limitRatio) : false;
  const touchedLimitUp = preClose && high ? isPriceLimitUp(high, preClose, limitRatio) : false;

  const topBulls = (peers?.topBulls || []).filter((p) => !isStStockName(p?.name));
  const topBears = (peers?.topBears || []).filter((p) => !isStStockName(p?.name));
  const bullStat = summarizePeers(topBulls);
  const bearStat = summarizePeers(topBears);

  const bullLeadWeak =
    bullStat.count > 0 &&
    ((bullStat.avgPct !== null && bullStat.avgPct <= -2.5) ||
      (bullStat.worstPct !== null && bullStat.worstPct <= -4.0));
  const bearStillWeak = bearStat.count > 0 && bearStat.avgPct !== null && bearStat.avgPct <= -3.0;
  const sectorRetreat = bullLeadWeak || (bearStillWeak && bullStat.avgPct !== null && bullStat.avgPct < 1.5);

  const exhaustionCount = Number(intraday?.exhaustionCount) || 0;
  const exhaustionEvents = Array.isArray(intraday?.exhaustionEvents) ? intraday.exhaustionEvents : [];
  const unsealedStreak = Number(intraday?.unsealedStreak) || 0;

  const reasons = [];
  const pushReason = (level, tag, text) => {
    reasons.push({ level, tag, text });
  };

  // 近期突发公告风险（即便涨停也提示留意）
  const recentRisks = Array.isArray(riskEvents) ? riskEvents.filter(Boolean) : [];
  if (recentRisks.length > 0) {
    const first = recentRisks[0];
    const title = first.title || first.category || first.summary || "重大风险公告";
    pushReason("red", "公告", `近7日风险公告：${String(title).slice(0, 42)}`);
  }

  // 行情缺失保护
  if (price === null || preClose === null) {
    const hasRisk = reasons.some((r) => r.level === "red");
    return {
      code,
      name,
      mode,
      level: hasRisk ? "red" : "green",
      actionLabel: hasRisk ? "立即清仓" : "暂无实时行情",
      suggestion: hasRisk ? "存在近期风险公告，建议核实公告内容并评估减仓。" : "等待开盘或历史行情加载。",
      reasons: hasRisk ? reasons : [{ level: "green", tag: "提示", text: "暂未获取到当日有效报价" }],
      metrics: {
        price: null,
        preClose,
        openPct: null,
        pct: null,
        highPct: null,
        pullbackFromHighPct: null,
        vwap: null,
        belowVwap: false,
        amtRatioPrevDay: null,
        exhaustionCount: 0,
        exhaustionEvents: [],
        unsealedStreak: 0,
        costPrice,
        pnlPct: null,
        stopLossPct,
        ma5: ma5 !== null ? round(ma5, 2) : null,
        ma10: ma10 !== null ? round(ma10, 2) : null,
        prevLow: prevLow !== null ? round(prevLow, 2) : null,
        prevWasLimitUp,
        isLimitUpNow: false,
        touchedLimitUp: false,
        limitRatio,
      },
      sectorSnapshot: {
        groups: peers?.groups || [],
        poolSize: peers?.poolSize || 0,
        topBulls,
        topBears,
        bullAvgPct: bullStat.avgPct,
        bearAvgPct: bearStat.avgPct,
        bullLeadWeak,
        bearStillWeak,
        sectorRetreat,
      },
      riskEvents: recentRisks,
    };
  }

  // 如果当前封死涨停，不触发价格类红色/橙色清仓警报
  if (isLimitUpNow) {
    pushReason("green", "涨停", `封死涨停（+${round(pct, 2)}%），趋势极强`);
    if (bullStat.avgPct !== null && bullStat.avgPct >= 2.0) {
      pushReason("green", "板块", `题材多头锚共振走强（均 ${bullStat.avgPct >= 0 ? "+" : ""}${bullStat.avgPct}%）`);
    }
  } else {
    // ================= 🔴 立即清仓（硬风控） =================
    // 1. 硬止损
    if (pnlPct !== null && pnlPct <= stopLossPct) {
      pushReason("red", "止损", `触发硬止损线：当前浮亏 ${round(pnlPct, 2)}% ≤ 止损 ${stopLossPct}%`);
    }

    // 2. 竞价不及预期（短线接力对称卖出）
    if (mode === "relay") {
      if (openPct !== null && openPct <= -2.5 && (session.key === "auction" || (pct !== null && pct <= 0))) {
        pushReason("red", "竞价", `竞价大幅低开 ${round(openPct, 2)}% 不及预期（现 ${pct >= 0 ? "+" : ""}${round(pct, 2)}%），开盘直接清仓`);
      } else if (
        openPct !== null &&
        openPct < 0 &&
        bullStat.avgPct !== null &&
        bullStat.avgPct < 0 &&
        (session.key === "auction" || (pct !== null && pct <= 0))
      ) {
        pushReason(
          "red",
          "竞价",
          `自身低开 ${round(openPct, 2)}% 且题材多头锚竞价走弱（均 ${bullStat.avgPct}%），开盘直接清仓`,
        );
      }
    }

    // 3. 二次上攻衰竭（用户核心规则）
    if (intraday && exhaustionCount >= 2) {
      const e1 = exhaustionEvents[0];
      const e2 = exhaustionEvents[exhaustionEvents.length - 1];
      pushReason(
        "red",
        "盘中",
        `出现第 ${exhaustionCount} 次上攻衰竭（首次 ${e1.time} +${e1.pct}%，本次 ${e2.time} 冲高 +${e2.waveHighPct}% 后回落 ${e2.ddPct}%），全部清仓走人`,
      );
    }

    // 4. 炸板回封失败
    if (intraday) {
      if ((touchedLimitUp || intraday.touchedLimitUp) && unsealedStreak >= 5 && pullbackFromHighPct >= 2.5) {
        pushReason("red", "炸板", `盘中触板后炸板持续 ${unsealedStreak} 分钟回封失败（回落 ${round(pullbackFromHighPct, 2)}%）`);
      }
    } else if (touchedLimitUp && pullbackFromHighPct >= 2.5) {
      pushReason("red", "炸板", `盘中触板后炸板回落 ${round(pullbackFromHighPct, 2)}%（未回封）`);
    }

    // 5. 避开早盘 09:30~10:15 洗盘坑的破均线走弱
    if (intraday) {
      if (intraday.belowVwapStreakAfter1015 >= 3 && ((pct !== null && pct < 0) || pullbackFromHighPct >= 3.5)) {
        pushReason(
          "red",
          "盘中",
          `10:15 后持续跌破分时均线走弱（连续 ${intraday.belowVwapStreakAfter1015} 分钟，回落 ${round(pullbackFromHighPct, 2)}%），疑似派发`,
        );
      }
    } else if (
      session.key !== "auction" &&
      session.key !== "early" &&
      pullbackFromHighPct >= 4.0 &&
      (belowVwap || (openPct !== null && pct !== null && pct <= openPct - 2.0))
    ) {
      pushReason(
        "red",
        "盘中",
        `高点回落 ${round(pullbackFromHighPct, 2)}% 且${belowVwap ? "跌破分时均线" : "跌破开盘价2%以上"}，疑似派发`,
      );
    }

    // 6. 板块核心多头跳水共振
    if (bullLeadWeak && pct !== null && pct < 0 && (belowVwap || pct <= -2.0)) {
      const leadText = bullStat.worstPct !== null && bullStat.worstPct <= -4.0
        ? `核心多头最弱 ${bullStat.worstPct}%`
        : `多头锚均 ${bullStat.avgPct}%`;
      pushReason("red", "板块", `题材核心多头跳水（${leadText}）且自身翻绿走弱（${round(pct, 2)}%）`);
    }

    // 7. 破昨日涨停起涨低点
    if (mode === "relay" && prevWasLimitUp && prevLow !== null && price < prevLow * 0.995) {
      pushReason("red", "破位", `跌破昨日涨停起涨低点（${round(prevLow, 2)} 元）`);
    }

    // 8. 尾盘未封板全部清仓（用户核心纪律）
    if (mode === "relay" && (session.key === "late" || session.key === "post")) {
      pushReason(
        "red",
        "尾盘",
        `当日未封死涨停（现 ${pct >= 0 ? "+" : ""}${round(pct, 2)}%），按短线纪律尾盘全部清仓`,
      );
    }

    // 9. 趋势模式破位规则
    if (mode === "trend") {
      if (belowMa10) {
        pushReason("red", "趋势", `有效跌破 10 日线（现 ${round(price, 2)} < MA10 ${round(ma10, 2)}），波段破位`);
      } else if ((session.key === "late" || session.key === "post") && belowMa5 && pct !== null && pct <= -1.5) {
        pushReason("red", "尾盘", `尾盘确认跌破 5 日线（现 ${round(price, 2)} < MA5 ${round(ma5, 2)}）且走弱 ${round(pct, 2)}%`);
      }
    }

    // ================= 🟠 减仓 / 先走一部分 =================
    const hasRed = reasons.some((r) => r.level === "red");
    if (!hasRed) {
      // 1. 首次盘中上攻衰竭（用户核心规则）
      if (intraday && exhaustionCount === 1) {
        const e1 = exhaustionEvents[0];
        const tag = e1.rawTime < "1030" ? "早盘" : "盘中";
        pushReason(
          "orange",
          tag,
          `首次上攻衰竭（${e1.time} 冲高 +${e1.waveHighPct}% 后回落 ${e1.ddPct}%），建议先走一部分锁利；若再现衰竭则全清`,
        );
      } else if (!intraday && pct !== null && pct >= 5.0 && pullbackFromHighPct >= 1.5) {
        const tag = session.key === "early" ? "早盘" : "盘中";
        pushReason(
          "orange",
          tag,
          `冲高 +${round(pct, 2)}% 后回落 ${round(pullbackFromHighPct, 2)}% 未封板，建议先走一部分锁利`,
        );
      }

      // 2. 早盘 09:30~10:15 分歧洗盘警戒（不割地板）
      if (
        session.key === "early" &&
        belowVwap &&
        ((amtRatioPrevDay !== null && amtRatioPrevDay >= 60) || pullbackFromHighPct >= 3.5)
      ) {
        const amtText = amtRatioPrevDay !== null ? `占昨额 ${amtRatioPrevDay}%，` : "";
        pushReason(
          "orange",
          "早盘",
          `早盘分歧破分时均线（${amtText}回落 ${round(pullbackFromHighPct, 2)}%），防地板误杀，先观察反抽承接`,
        );
      }

      // 3. 竞价小幅低开但板块未垮
      if (
        mode === "relay" &&
        (session.key === "auction" || (session.key === "early" && pct !== null && pct < 1.0)) &&
        openPct !== null &&
        openPct < 0 &&
        openPct > -2.5
      ) {
        pushReason("orange", "竞价", `小幅低开 ${round(openPct, 2)}% 略不及预期，紧盯开盘反抽承接`);
      }

      // 4. 板块分歧红盘减仓
      if (sectorRetreat && pct !== null && pct >= 0) {
        pushReason("orange", "板块", `题材前排走弱分歧（多头均 ${bullStat.avgPct ?? "-"}% / 空头均 ${bearStat.avgPct ?? "-"}%），可趁红盘减仓`);
      }

      // 5. 趋势模式盘中破 5 日线
      if (mode === "trend" && belowMa5 && session.key !== "late" && session.key !== "post") {
        pushReason("orange", "趋势", `盘中跌破 5 日线（${round(ma5, 2)} 元），关注尾盘能否收回`);
      }
    }

    // ================= 🟢 持股格局 =================
    if (!reasons.length) {
      if (pct !== null && pct >= 0) {
        pushReason("green", "持股", `走势健康（${pct >= 0 ? "+" : ""}${round(pct, 2)}%），未触发任何清仓或预警信号`);
      } else {
        pushReason("green", "观察", `小幅震荡（${round(pct, 2)}%），未破关键支撑位，暂可观察承接`);
      }
      if (bullStat.avgPct !== null && bullStat.avgPct >= 2.0) {
        pushReason("green", "板块", `题材多头锚走强支撑（均 +${bullStat.avgPct}%）`);
      }
      if (ma5 !== null && price >= ma5) {
        pushReason("green", "均线", `稳居 5 日线上方（MA5 ${round(ma5, 2)} 元）`);
      }
    }
  }

  const hasRed = reasons.some((r) => r.level === "red");
  const hasOrange = reasons.some((r) => r.level === "orange");
  const level = hasRed ? "red" : hasOrange ? "orange" : "green";
  const actionLabel = level === "red"
    ? "立即清仓"
    : level === "orange"
      ? (exhaustionCount === 1 ? "减仓 / 先走一部分" : "逢高减仓/预警")
      : "持股格局";

  let suggestion = "未触发风控条件，按原计划持股观察。";
  if (isLimitUpNow && level === "green") {
    suggestion = "涨停封死，继续格局持有，留意明日竞价与炸板风险。";
  } else if (level === "red") {
    suggestion = "已触发清仓纪律，建议全部清仓走人。";
  } else if (level === "orange") {
    suggestion = exhaustionCount === 1
      ? "首次上攻衰竭，建议先兑现一部分仓位；若反包后再衰竭或尾盘未封板则全清。"
      : "出现分歧/预警信号，若反抽无力或板块持续走弱建议逢高减仓锁利。";
  }

  return {
    code,
    name,
    mode,
    level,
    actionLabel,
    suggestion,
    reasons,
    metrics: {
      price: round(price, 2),
      preClose: round(preClose, 2),
      openPct: openPct !== null ? round(openPct, 2) : null,
      pct: pct !== null ? round(pct, 2) : null,
      highPct: highPct !== null ? round(highPct, 2) : null,
      pullbackFromHighPct: round(pullbackFromHighPct, 2),
      vwap,
      belowVwap,
      amtRatioPrevDay,
      exhaustionCount,
      exhaustionEvents,
      unsealedStreak,
      costPrice: costPrice !== null ? round(costPrice, 2) : null,
      pnlPct: pnlPct !== null ? round(pnlPct, 2) : null,
      stopLossPct,
      ma5: ma5 !== null ? round(ma5, 2) : null,
      ma10: ma10 !== null ? round(ma10, 2) : null,
      prevLow: prevLow !== null ? round(prevLow, 2) : null,
      prevWasLimitUp,
      isLimitUpNow,
      touchedLimitUp,
      limitRatio,
    },
    sectorSnapshot: {
      groups: peers?.groups || [],
      poolSize: peers?.poolSize || 0,
      topBulls,
      topBears,
      bullAvgPct: bullStat.avgPct,
      bearAvgPct: bearStat.avgPct,
      bullLeadWeak,
      bearStillWeak,
      sectorRetreat,
    },
    riskEvents: recentRisks,
  };
}
