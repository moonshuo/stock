import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { getLimitRatioPct, isPriceLimitDown, isPriceLimitUp } from "./sector-bull-bear.js";
import { selectTopPercent } from "./first-board-buy-score.js";

export const INTRADAY_SCORE_VERSION = "1.0";
export const MAX_INTRADAY_PCT = 3.5;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function lerpScore(value, xMin, xMax, yMin, yMax) {
  if (!Number.isFinite(value)) return yMin;
  if (xMax === xMin) return yMax;
  const t = clamp((value - xMin) / (xMax - xMin), 0, 1);
  return yMin + t * (yMax - yMin);
}

function buildIntradayPeerEntry(peer, peerQuotesMap) {
  const code = normalizeCode(peer?.code);
  const quote = peerQuotesMap instanceof Map ? peerQuotesMap.get(code) : peerQuotesMap?.[code];
  const limitRatio = Number(peer?.metrics?.limitRatio) || Number(quote?.limitRatio) || getLimitRatioPct(code, peer?.name || "");
  const openPct = Number.isFinite(Number(quote?.openPct)) ? Number(quote.openPct) : null;
  const pct = Number.isFinite(Number(quote?.pct)) ? Number(quote.pct) : openPct;
  const liftPct = pct !== null && openPct !== null ? pct - openPct : 0;
  const normNow = pct !== null && limitRatio > 0 ? pct / limitRatio : null;
  const normLift = limitRatio > 0 ? liftPct / limitRatio : 0;
  const isLimitUpNow =
    quote && Number.isFinite(quote.close) && Number.isFinite(quote.preClose) && quote.preClose > 0
      ? isPriceLimitUp(quote.close, quote.preClose, limitRatio)
      : (pct !== null ? pct >= limitRatio - 0.25 : false);
  const isLimitDownNow =
    quote && Number.isFinite(quote.close) && Number.isFinite(quote.preClose) && quote.preClose > 0
      ? isPriceLimitDown(quote.close, quote.preClose, limitRatio)
      : (pct !== null ? pct <= -limitRatio + 0.25 : false);

  return {
    code,
    name: peer?.name || code,
    yesterdayScore: Number(peer?.totalScore) || 0,
    yesterdayTier: peer?.tier || "",
    yesterdayPattern: peer?.patternLabel || "",
    limitRatio,
    openPct: openPct !== null ? round(openPct, 2) : null,
    pct: pct !== null ? round(pct, 2) : null,
    liftPct: round(liftPct, 2),
    normNow: normNow !== null ? round(normNow, 3) : null,
    normLift: round(normLift, 3),
    isLimitUpNow,
    isLimitDownNow,
  };
}

/**
 * 盘中 5 分钟实时买入评分（满分 100）：
 *  1) 空头盘中弱转强（30 分，连续线性：现价涨幅 + 相对开盘修复加权）
 *  2) 多头盘中封板共振（25 分，连续线性：现价涨幅 13 + 红盘率 8 + 封板奖励 4）
 *  3) 目标首板自身盘中承接（25 分，硬门槛：≤ 3.5% 且未封死涨停；现价位置 12 + 日内走强 5 + 预估量比 8）
 *  4) 昨日观察评分底子（20 分）
 */
export function scoreIntradayCandidate({
  candidate,
  liveQuote,
  unionBulls = [],
  unionBears = [],
  unionGroups = [],
  unionPoolSize = 0,
  peerQuotesMap = new Map(),
  baselineItem = null,
  tradingMinutesElapsed = 30,
  ratio = 0.30,
}) {
  const code = normalizeCode(candidate?.code);
  const name = String(candidate?.name || code).trim();
  const watchScore = Number(candidate?.totalScore) || 0;
  const limitRatio = getLimitRatioPct(code, name);

  const cleanBears = (unionBears || []).filter((p) => !isStStockName(p?.name));
  const cleanBulls = (unionBulls || []).filter((p) => !isStStockName(p?.name));
  const bearPeers = selectTopPercent(cleanBears, ratio).map((p) => buildIntradayPeerEntry(p, peerQuotesMap));
  const bullPeers = selectTopPercent(cleanBulls, ratio).map((p) => buildIntradayPeerEntry(p, peerQuotesMap));

  // --- 维度 1：空头盘中弱转强（30 分） ---
  let bearScore = 6;
  let bearLabel = "昨日无空头 · 强一致防兑现";
  let bearAvgPct = null;
  let bearAvgLift = null;
  let bearEffNorm = null;
  const noBearConsistency = bearPeers.length === 0;
  const validBears = bearPeers.filter((b) => b.pct !== null && b.normNow !== null);

  if (!noBearConsistency) {
    if (!validBears.length) {
      bearScore = 6;
      bearLabel = "空头缺实时行情";
    } else {
      let wSum = 0;
      let effSum = 0;
      let pctSum = 0;
      let liftSum = 0;
      for (const b of validBears) {
        const w = Math.max(40, b.yesterdayScore);
        const eff = b.normNow + clamp(b.normLift || 0, -0.30, 0.35) * 0.35;
        wSum += w;
        effSum += w * eff;
        pctSum += w * b.pct;
        liftSum += w * (b.liftPct || 0);
      }
      bearEffNorm = effSum / wSum;
      bearAvgPct = pctSum / wSum;
      bearAvgLift = liftSum / wSum;

      if (bearEffNorm <= 0) {
        bearScore = Math.round(lerpScore(bearEffNorm, -1.0, 0.0, 0, 23));
      } else {
        bearScore = Math.round(lerpScore(bearEffNorm, 0.0, 0.35, 23, 30));
      }
      if (bearEffNorm >= 0.25) bearLabel = "空头强势翻红修复";
      else if (bearEffNorm >= 0.08) bearLabel = "空头翻红弱转强";
      else if (bearEffNorm >= -0.05) bearLabel = "空头拉升接近平盘";
      else if (bearEffNorm >= -0.25) bearLabel = "空头小幅水下承接";
      else if (bearEffNorm >= -0.55) bearLabel = "空头中幅低走";
      else bearLabel = "空头深跌压制";
    }
  }

  // --- 维度 2：多头盘中封板共振（25 分） ---
  let bullScore = 4;
  let bullAvgPct = null;
  let bullRedRatio = null;
  let bullLimitUpCount = 0;
  let bullLabel = "无显著多头";
  const validBulls = bullPeers.filter((b) => b.pct !== null && b.normNow !== null);

  if (validBulls.length > 0) {
    let wSum = 0;
    let normSum = 0;
    let pctSum = 0;
    let redCount = 0;
    for (const b of validBulls) {
      const w = Math.max(40, b.yesterdayScore);
      wSum += w;
      normSum += w * b.normNow;
      pctSum += w * b.pct;
      if (b.pct > 0) redCount += 1;
      if (b.isLimitUpNow) bullLimitUpCount += 1;
    }
    const bullWeightedNorm = normSum / wSum;
    bullAvgPct = pctSum / wSum;
    bullRedRatio = redCount / validBulls.length;

    const magScore = lerpScore(bullWeightedNorm, -0.20, 0.65, 0, 13);
    const breadthScore = lerpScore(bullRedRatio, 0, 0.85, 0, 8);
    const sealBonus = bullLimitUpCount >= 2 ? 4 : bullLimitUpCount === 1 ? 2.5 : 0;
    bullScore = Math.min(25, Math.round(magScore + breadthScore + sealBonus));

    if (bullLimitUpCount >= 2) bullLabel = `多头${bullLimitUpCount}股封板带队`;
    else if (bullLimitUpCount === 1) bullLabel = "多头1股封板共振";
    else if (bullScore >= 18) bullLabel = "多头集体走强";
    else if (bullScore >= 11) bullLabel = "多头温和红盘";
    else if (bullScore >= 6) bullLabel = "多头盘中分化";
    else bullLabel = "多头弱势回落";
  }

  // --- 硬门槛检查（严格 ≤ 3.5% 且未封死涨停） ---
  const openPct = liveQuote && Number.isFinite(liveQuote.openPct) ? Number(liveQuote.openPct) : null;
  const pct = liveQuote && Number.isFinite(liveQuote.pct) ? Number(liveQuote.pct) : openPct;
  const preClose = liveQuote && Number.isFinite(liveQuote.preClose) && liveQuote.preClose > 0 ? Number(liveQuote.preClose) : null;
  const highPct = liveQuote && preClose && Number.isFinite(liveQuote.high) ? ((liveQuote.high - preClose) / preClose) * 100 : pct;
  const drawdownPct = highPct !== null && pct !== null ? Math.max(0, highPct - pct) : 0;
  const liftPct = pct !== null && openPct !== null ? pct - openPct : 0;
  const isLimitUpNow = Boolean(
    liveQuote && preClose && Number.isFinite(liveQuote.close)
      ? isPriceLimitUp(liveQuote.close, preClose, limitRatio)
      : (pct !== null && pct >= limitRatio - 0.25),
  );

  let eligible = true;
  let filterReason = null;
  if (!liveQuote || pct === null) {
    eligible = false;
    filterReason = "缺少盘中实时行情";
  } else if (isLimitUpNow) {
    eligible = false;
    filterReason = "盘中已封死涨停（不追板）";
  } else if (pct > MAX_INTRADAY_PCT) {
    eligible = false;
    filterReason = `盘中涨幅 +${pct.toFixed(2)}% > ${MAX_INTRADAY_PCT}%（不追高）`;
  }

  // --- 维度 3：目标首板自身盘中承接（25 分） ---
  let estVolRatio = null;
  let selfVolScore = 4;
  let selfVolLabel = "量比中性";
  if (liveQuote && Number(liveQuote.amount) > 0 && Number(candidate?.watchAmountYi) > 0) {
    const mins = clamp(Number(tradingMinutesElapsed) || 30, 5, 120);
    // A 股早盘成交额占全天比例经验曲线：开盘 5 分钟约 18%，午间收盘 120 分钟约 60%
    const frac = clamp(0.18 + (mins / 120) * 0.42, 0.18, 0.60);
    const estFullDayAmt = Number(liveQuote.amount) / frac;
    estVolRatio = estFullDayAmt / (Number(candidate.watchAmountYi) * 1e8);
    selfVolLabel = `预估量比 ${estVolRatio.toFixed(2)}x`;
    if (estVolRatio < 0.85) {
      selfVolScore = lerpScore(estVolRatio, 0.35, 0.85, 1, 6);
    } else if (estVolRatio <= 2.2) {
      selfVolScore = estVolRatio <= 1.5
        ? lerpScore(estVolRatio, 0.85, 1.5, 6, 8)
        : lerpScore(estVolRatio, 1.5, 2.2, 8, 6.5);
    } else {
      selfVolScore = lerpScore(estVolRatio, 2.2, 3.8, 6.5, 2);
    }
  }

  let selfScore = 0;
  if (eligible && pct !== null) {
    const posScore = lerpScore(pct, -2.5, MAX_INTRADAY_PCT, 0, 12);
    const liftScore = lerpScore(liftPct, -2.0, 2.5, 0, 5);
    selfScore = Math.min(25, Math.round(posScore + liftScore + selfVolScore));
  }

  // --- 维度 4：昨日观察评分底子（20 分） ---
  const watchBaseScore = Math.round(clamp((watchScore - 55) / 40, 0, 1) * 20);

  // --- 盘中风控扣分 ---
  const penalties = [];
  const coreBearNuke = bearPeers.some((b) => b.yesterdayScore >= 75 && (b.isLimitDownNow || (b.pct !== null && b.pct <= -6.0)));
  if (coreBearNuke) {
    penalties.push({ key: "core_bear_nuke", label: "核心空头深跌核按钮", points: -15 });
  }
  const coreBullFail = bullPeers.some((b) => b.yesterdayScore >= 75 && b.pct !== null && b.pct <= -4.0);
  if (coreBullFail) {
    penalties.push({ key: "core_bull_fail", label: "核心多头大跌掉队", points: -12 });
  }
  if (eligible && drawdownPct >= 3.5) {
    penalties.push({ key: "intraday_upper_shadow", label: `冲高回落${drawdownPct.toFixed(1)}%`, points: -12 });
  }
  if (eligible && pct !== null && pct <= -2.5) {
    penalties.push({ key: "self_weak_intraday", label: "自身盘中走弱大跌", points: -15 });
  }

  const penaltyPoints = penalties.reduce((sum, p) => sum + p.points, 0);
  const rawTotal = eligible ? bearScore + bullScore + selfScore + watchBaseScore : bearScore + bullScore + watchBaseScore;
  const totalScore = clamp(rawTotal + penaltyPoints, 0, 100);
  const hasHardRisk = penalties.some(
    (p) => p.key === "core_bear_nuke" || p.key === "intraday_upper_shadow" || p.key === "self_weak_intraday",
  );

  let grade = "C";
  let gradeLabel = "放弃回避";
  if (!eligible) {
    grade = "SKIP";
    gradeLabel = isLimitUpNow ? "已封板跟踪" : `超${MAX_INTRADAY_PCT}%跟踪`;
  } else if (totalScore >= 80 && !hasHardRisk) {
    grade = "S";
    gradeLabel = "强共振买点";
  } else if (totalScore >= 68 && !hasHardRisk) {
    grade = "A";
    gradeLabel = "可介入买点";
  } else if (totalScore >= 55) {
    grade = "B";
    gradeLabel = "观察等待";
  }

  // --- 对比 09:30 基准，识别「盘中弱转强新信号」 ---
  const baselineScore = Number.isFinite(Number(baselineItem?.totalScore)) ? Number(baselineItem.totalScore) : null;
  const baselineGrade = baselineItem?.grade || null;
  const deltaFromOpen = baselineScore !== null ? totalScore - baselineScore : null;

  let isNewSignal = false;
  if (eligible && !hasHardRisk && (grade === "S" || grade === "A")) {
    const promotedFromBC = (baselineGrade === "B" || baselineGrade === "C" || !baselineGrade) && (deltaFromOpen === null || deltaFromOpen >= 8);
    const pulledBackFromSkip = baselineGrade === "SKIP";
    const upgradedAToS = baselineGrade === "A" && grade === "S" && (deltaFromOpen !== null && deltaFromOpen >= 5);
    if (promotedFromBC || pulledBackFromSkip || upgradedAToS) {
      isNewSignal = true;
    }
  }

  let signalSummary = "";
  if (isNewSignal) {
    const parts = [];
    if (baselineScore !== null) {
      parts.push(`${baselineScore}(${baselineGrade}) → ${totalScore}(${grade}) ${deltaFromOpen >= 0 ? `+${deltaFromOpen}` : deltaFromOpen}分`);
    } else {
      parts.push(`新进 ${totalScore}(${grade})`);
    }
    const liftedBear = [...validBears].sort((a, b) => (b.liftPct || 0) - (a.liftPct || 0))[0];
    if (liftedBear && liftedBear.liftPct >= 1.5) {
      parts.push(`空头${liftedBear.name}由${liftedBear.openPct >= 0 ? "+" : ""}${liftedBear.openPct?.toFixed(1)}%拉至${liftedBear.pct >= 0 ? "+" : ""}${liftedBear.pct?.toFixed(1)}%`);
    }
    const sealedBull = validBulls.find((b) => b.isLimitUpNow);
    if (sealedBull) {
      parts.push(`多头${sealedBull.name}封板`);
    }
    signalSummary = parts.join(" · ");
  }

  return {
    code,
    name,
    eligible,
    filterReason,
    totalScore,
    grade,
    gradeLabel,
    hasHardRisk,
    isLimitUpNow,
    pct: pct !== null ? round(pct, 2) : null,
    openPct: openPct !== null ? round(openPct, 2) : null,
    highPct: highPct !== null ? round(highPct, 2) : null,
    drawdownPct: round(drawdownPct, 2),
    liftPct: round(liftPct, 2),
    price: liveQuote && Number.isFinite(liveQuote.close) ? round(liveQuote.close, 2) : null,
    estVolRatio: estVolRatio !== null ? round(estVolRatio, 2) : null,
    watchScore,
    watchGrade: candidate?.grade || "",
    patternType: candidate?.patternType || "",
    patternLabel: candidate?.patternLabel || "",
    topics: candidate?.topics || [],
    sectorHint: candidate?.sectorHint || "",
    circMvYi: candidate?.metrics?.circMvYi ?? null,
    baselineScore,
    baselineGrade,
    deltaFromOpen,
    isNewSignal,
    signalSummary,
    dimensions: {
      bearRecovery: {
        score: bearScore,
        max: 30,
        label: "空头转强",
        detail: bearLabel,
        noBearConsistency,
        avgPct: bearAvgPct !== null ? round(bearAvgPct, 2) : null,
        avgLiftPct: bearAvgLift !== null ? round(bearAvgLift, 2) : null,
      },
      bullResonance: {
        score: bullScore,
        max: 25,
        label: "多头共振",
        detail: bullLabel,
        avgPct: bullAvgPct !== null ? round(bullAvgPct, 2) : null,
        redRatioPct: bullRedRatio !== null ? round(bullRedRatio * 100, 0) : null,
        limitUpCount: bullLimitUpCount,
      },
      selfAuction: {
        score: selfScore,
        max: 25,
        label: "盘中承接",
        detail: eligible
          ? `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% · ${selfVolLabel}`
          : filterReason,
        estVolRatio: estVolRatio !== null ? round(estVolRatio, 2) : null,
      },
      watchBase: {
        score: watchBaseScore,
        max: 20,
        label: "观察底子",
        detail: `昨日观察 ${watchScore} 分`,
      },
    },
    penalties,
    sectorSnapshot: {
      groups: unionGroups,
      poolSize: unionPoolSize,
      totalBearCount: cleanBears.length,
      selectedBearCount: bearPeers.length,
      totalBullCount: cleanBulls.length,
      selectedBullCount: bullPeers.length,
      topBears: bearPeers,
      topBulls: bullPeers,
      noBearConsistency,
    },
  };
}
