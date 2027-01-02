import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { getLimitRatioPct, isPriceLimitDown, isPriceLimitUp } from "./sector-bull-bear.js";

export const BUY_SCORE_VERSION = "2.0";
export const RELATIVE_BEAR_MAX_SCORE = 22;
export const TOP_PERCENT_RATIO = 0.30;
export const MIN_OPEN_PCT = -3.0;
export const MAX_OPEN_PCT = 10.0;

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

/**
 * 按百分比截取前排标杆（保留原有降序）：
 * 空列表返回空数组；非空至少返回 1 只。
 */
export function selectTopPercent(list = [], ratio = TOP_PERCENT_RATIO) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const safeRatio = clamp(Number(ratio) || TOP_PERCENT_RATIO, 0.05, 1);
  const count = Math.max(1, Math.ceil(list.length * safeRatio));
  return list.slice(0, count);
}

function buildPeerEntry(peer, peerQuotesMap) {
  const code = normalizeCode(peer?.code);
  const quote = peerQuotesMap instanceof Map ? peerQuotesMap.get(code) : peerQuotesMap?.[code];
  const limitRatio = Number(peer?.metrics?.limitRatio) || Number(quote?.limitRatio) || getLimitRatioPct(code, peer?.name || "");
  const openPct = Number.isFinite(Number(quote?.openPct)) ? Number(quote.openPct) : null;
  const normOpen = openPct !== null && limitRatio > 0 ? openPct / limitRatio : null;
  const isLimitDownOpen = openPct !== null ? openPct <= -limitRatio + 0.5 : false;
  return {
    code,
    name: peer?.name || code,
    yesterdayScore: Number(peer?.totalScore) || 0,
    yesterdayTier: peer?.tier || "",
    yesterdayPattern: peer?.patternLabel || "",
    yesterdayPct: peer?.metrics?.pct ?? null,
    limitRatio,
    openPct: openPct !== null ? round(openPct, 2) : null,
    normOpen: normOpen !== null ? round(normOpen, 3) : null,
    closePct: Number.isFinite(Number(quote?.pct)) ? round(Number(quote.pct), 2) : null,
    isLimitDownOpen,
    isRelativeBear: Boolean(peer?.isRelativeBear),
  };
}

/**
 * 单只候选股的「一进二 · 竞价买入评分」（满分 100 分）
 * 维度：
 *   1) 昨日并集前 30% 最大空头竞价弱转强（30 分）
 *      - 昨日无空头 = 强一致，今日易兑现 -> 固定低分 6/30 并标红提示
 *   2) 昨日并集前 30% 最大多头竞价高开共振（25 分）
 *   3) 目标首板自身今日竞价表现（25 分，硬性要求：非一字且开盘涨幅 <= 3.5%）
 *   4) 昨日观察评分底子（20 分）
 */
export function scoreBuyCandidate({
  candidate,
  tQuote,
  unionBulls = [],
  unionBears = [],
  unionGroups = [],
  unionPoolSize = 0,
  peerQuotesMap = new Map(),
  t1Quote = null,
  volMeta = { mode: "open_only", ratio: null },
  ratio = TOP_PERCENT_RATIO,
  relativeBears = [],
  focusMeta = null,
}) {
  const code = normalizeCode(candidate?.code);
  const name = String(candidate?.name || code).trim();
  const watchScore = Number(candidate?.totalScore) || 0;

  // 防御性剔除 ST/*ST 标杆后，截取昨日并集池前 30% 空头与前 30% 多头；无绝对空头时启用相对空头(后排锚)
  const cleanBears = (unionBears || []).filter((p) => !isStStockName(p?.name));
  const cleanRelativeBears = (relativeBears || []).filter((p) => !isStStockName(p?.name));
  const usingRelativeBears = cleanBears.length === 0 && cleanRelativeBears.length > 0;
  const cleanBulls = (unionBulls || []).filter((p) => !isStStockName(p?.name));
  const topBearsRaw = usingRelativeBears
    ? cleanRelativeBears
    : selectTopPercent(cleanBears, ratio);
  const topBullsRaw = selectTopPercent(cleanBulls, ratio);
  const bearPeers = topBearsRaw.map((p) => buildPeerEntry(p, peerQuotesMap));
  const bullPeers = topBullsRaw.map((p) => buildPeerEntry(p, peerQuotesMap));

  // 计算真实走势结果（历史复盘与回测共用）
  let outcome = null;
  if (tQuote && Number.isFinite(tQuote.open) && tQuote.open > 0 && Number.isFinite(tQuote.close) && tQuote.close > 0) {
    const preClose = Number.isFinite(tQuote.preClose) && tQuote.preClose > 0 ? tQuote.preClose : null;
    const tLimitRatio = getLimitRatioPct(code, name);
    const promotedTo2Board = preClose ? isPriceLimitUp(tQuote.close, preClose, tLimitRatio) : false;
    const tClosePct = preClose ? ((tQuote.close - preClose) / preClose) * 100 : null;
    const tHighPct = preClose && Number.isFinite(tQuote.high) ? ((tQuote.high - preClose) / preClose) * 100 : null;
    const tLowPct = preClose && Number.isFinite(tQuote.low) ? ((tQuote.low - preClose) / preClose) * 100 : null;
    const openToClosePct = ((tQuote.close - tQuote.open) / tQuote.open) * 100;
    const openToHighPct = Number.isFinite(tQuote.high) ? ((tQuote.high - tQuote.open) / tQuote.open) * 100 : null;

    let nextOpenPnlPct = null;
    let nextHighPnlPct = null;
    let nextClosePnlPct = null;
    if (t1Quote && Number.isFinite(t1Quote.open) && t1Quote.open > 0) {
      nextOpenPnlPct = ((t1Quote.open - tQuote.open) / tQuote.open) * 100;
      if (Number.isFinite(t1Quote.high) && t1Quote.high > 0) {
        nextHighPnlPct = ((t1Quote.high - tQuote.open) / tQuote.open) * 100;
      }
      if (Number.isFinite(t1Quote.close) && t1Quote.close > 0) {
        nextClosePnlPct = ((t1Quote.close - tQuote.open) / tQuote.open) * 100;
      }
    }

    outcome = {
      tOpenPct: round(tQuote.openPct, 2),
      tClosePct: round(tClosePct, 2),
      tHighPct: round(tHighPct, 2),
      tLowPct: round(tLowPct, 2),
      promotedTo2Board,
      openToClosePct: round(openToClosePct, 2),
      openToHighPct: round(openToHighPct, 2),
      hasT1: nextOpenPnlPct !== null,
      nextOpenPnlPct: round(nextOpenPnlPct, 2),
      nextHighPnlPct: round(nextHighPnlPct, 2),
      nextClosePnlPct: round(nextClosePnlPct, 2),
    };
  }

  // --- 维度 1：昨日最大空头 · 竞价弱转强（30 分） ---
  let bearScore = 6;
  let bearLabel = "昨日无空头 · 强一致防兑现";
  let bearWeightedNormOpen = null;
  let bearAvgOpenPct = null;
  const validBears = bearPeers.filter((b) => b.openPct !== null && b.normOpen !== null);
  const noBearConsistency = bearPeers.length === 0;

  if (!noBearConsistency) {
    if (validBears.length === 0) {
      bearScore = 6;
      bearLabel = "空头缺竞价数据";
    } else {
      let wSum = 0;
      let normSum = 0;
      let pctSum = 0;
      for (const b of validBears) {
        const w = Math.max(40, b.yesterdayScore);
        wSum += w;
        normSum += w * b.normOpen;
        pctSum += w * b.openPct;
      }
      bearWeightedNormOpen = normSum / wSum;
      bearAvgOpenPct = pctSum / wSum;

      if (usingRelativeBears) {
        // 相对空头（无绝对大空头时的后排锚）封顶 22/30，与真分歧转一致拉开差距
        if (bearWeightedNormOpen <= 0) {
          bearScore = Math.round(lerpScore(bearWeightedNormOpen, -1.0, 0.0, 0, 17));
        } else {
          bearScore = Math.round(lerpScore(bearWeightedNormOpen, 0.0, 0.35, 17, RELATIVE_BEAR_MAX_SCORE));
        }
      } else if (bearWeightedNormOpen <= 0) {
        bearScore = Math.round(lerpScore(bearWeightedNormOpen, -1.0, 0.0, 0, 23));
      } else {
        bearScore = Math.round(lerpScore(bearWeightedNormOpen, 0.0, 0.35, 23, 30));
      }
      if (usingRelativeBears) {
        if (bearWeightedNormOpen >= 0.10) bearLabel = "后排高开转强";
        else if (bearWeightedNormOpen >= 0.00) bearLabel = "后排平开承接";
        else if (bearWeightedNormOpen >= -0.20) bearLabel = "后排微低开承接";
        else if (bearWeightedNormOpen >= -0.50) bearLabel = "后排中幅低开";
        else if (bearWeightedNormOpen >= -0.75) bearLabel = "后排较深低开";
        else bearLabel = "后排大低开走弱";
      } else {
        if (bearWeightedNormOpen >= 0.30) bearLabel = "空头大幅高开转强";
        else if (bearWeightedNormOpen >= 0.10) bearLabel = "空头高开弱转强";
        else if (bearWeightedNormOpen >= 0.00) bearLabel = "空头平开超预期";
        else if (bearWeightedNormOpen >= -0.20) bearLabel = "空头微低开承接";
        else if (bearWeightedNormOpen >= -0.50) bearLabel = "空头中幅低开";
        else if (bearWeightedNormOpen >= -0.75) bearLabel = "空头较深低开";
        else bearLabel = "空头大低开核按钮";
      }
    }
  }

  // --- 维度 2：昨日最大多头 · 竞价高开共振（25 分） ---
  let bullMagScore = 2;
  let bullBreadthScore = 2;
  let bullAvgOpenPct = null;
  let bullWeightedNormOpen = null;
  let bullRedRatio = null;
  let bullLabel = "无显著多头";
  const validBulls = bullPeers.filter((b) => b.openPct !== null && b.normOpen !== null);

  if (validBulls.length > 0) {
    let wSum = 0;
    let normSum = 0;
    let pctSum = 0;
    let redCount = 0;
    for (const b of validBulls) {
      const w = Math.max(40, b.yesterdayScore);
      wSum += w;
      normSum += w * b.normOpen;
      pctSum += w * b.openPct;
      if (b.openPct > 0) redCount += 1;
    }
    bullWeightedNormOpen = normSum / wSum;
    bullAvgOpenPct = pctSum / wSum;
    bullRedRatio = redCount / validBulls.length;

    bullMagScore = Math.round(lerpScore(bullWeightedNormOpen, -0.20, 0.50, 0, 15));
    bullBreadthScore = Math.round(lerpScore(bullRedRatio, 0, 0.85, 0, 10));

    if (bullMagScore + bullBreadthScore >= 21) bullLabel = "多头集体高开共振";
    else if (bullMagScore + bullBreadthScore >= 14) bullLabel = "多头温和红开";
    else if (bullMagScore + bullBreadthScore >= 7) bullLabel = "多头开盘分化";
    else bullLabel = "多头低开走弱";
  }
  const bullScore = bullMagScore + bullBreadthScore;

  // --- 硬门槛检查（仅参与非一字板且开盘涨幅 <= 10.0%） ---
  const openPct = tQuote && Number.isFinite(tQuote.openPct) ? Number(tQuote.openPct) : null;
  const tLimitRatio = Number(tQuote?.limitRatio) || getLimitRatioPct(code, name);
  const isOneWordOpen = Boolean(
    tQuote && (
      tQuote.isOneWordUp === true ||
      (
        Number.isFinite(tQuote.open) &&
        Number.isFinite(tQuote.preClose) &&
        tQuote.preClose > 0 &&
        isPriceLimitUp(tQuote.open, tQuote.preClose, tLimitRatio) &&
        (!Number.isFinite(tQuote.low) || tQuote.low >= tQuote.open - 0.005)
      )
    ),
  );
  let eligible = true;
  let filterReason = null;
  if (!tQuote || openPct === null) {
    eligible = false;
    filterReason = "缺少 T 日开盘竞价数据";
  } else if (isOneWordOpen) {
    eligible = false;
    filterReason = "竞价一字涨停（不参与）";
  } else if (openPct > MAX_OPEN_PCT) {
    eligible = false;
    filterReason = `竞价高开 +${openPct.toFixed(2)}% > ${MAX_OPEN_PCT}%（不参与）`;
  }

  // --- 维度 3：目标首板自身竞价表现（25 分：[-3.0%, +10.0%] 越低分越高，<-3.0% 记 0 分） ---
  const isTooLowOpen = openPct !== null && openPct < MIN_OPEN_PCT;
  let selfOpenScore = 0;
  let selfVolScore = 6;
  let selfVolLabel = "纯开盘价模式";
  if (openPct !== null && eligible && !isTooLowOpen) {
    selfOpenScore = Math.round(lerpScore(openPct, MIN_OPEN_PCT, MAX_OPEN_PCT, 15, 0));
  }

  if (volMeta?.mode === "live_auction" && Number.isFinite(volMeta.ratio)) {
    const r = volMeta.ratio;
    selfVolLabel = `竞价量比 ${(r * 100).toFixed(1)}%`;
    if (r >= 0.05 && r <= 0.15) selfVolScore = 10;
    else if ((r >= 0.03 && r < 0.05) || (r > 0.15 && r <= 0.22)) selfVolScore = 7;
    else if ((r >= 0.015 && r < 0.03) || r > 0.22) selfVolScore = 4;
    else selfVolScore = 2;
  } else if (volMeta?.mode === "intraday_5m" && Number.isFinite(volMeta.ratio)) {
    const r = volMeta.ratio;
    selfVolLabel = `首5分占比 ${(r * 100).toFixed(1)}%`;
    if (r >= 0.12 && r <= 0.35) selfVolScore = 10;
    else if ((r >= 0.07 && r < 0.12) || (r > 0.35 && r <= 0.50)) selfVolScore = 7;
    else selfVolScore = 4;
  }
  const selfScore = eligible && !isTooLowOpen ? Math.min(25, selfOpenScore + selfVolScore) : 0;

  // --- 维度 4：昨日观察评分底子（20 分） ---
  const watchBaseScore = Math.round(clamp(watchScore, 0, 100) * 0.20);

  // --- 负面风控扣分 ---
  const penalties = [];
  if (noBearConsistency) {
    penalties.push({ key: "no_bear_consistency", label: "昨日无空头(强一致防兑现)", points: 0 });
  }
  const primaryBear = validBears[0];
  const isAbsBearNuke = primaryBear && !primaryBear.isRelativeBear && primaryBear.yesterdayScore >= 75 && (primaryBear.normOpen <= -0.60 || primaryBear.isLimitDownOpen);
  const isRelBearNuke = primaryBear && primaryBear.isRelativeBear && primaryBear.isLimitDownOpen;
  if (isAbsBearNuke || isRelBearNuke) {
    penalties.push({
      key: "core_bear_nuke",
      label: isRelBearNuke ? `相对空头${primaryBear.name}跌停核按钮` : `核心空头${primaryBear.name}核按钮`,
      points: -15,
    });
  }
  const primaryBull = validBulls[0];
  if (primaryBull && primaryBull.yesterdayScore >= 75 && primaryBull.normOpen <= -0.20) {
    penalties.push({ key: "core_bull_weak", label: `核心多头${primaryBull.name}掉队`, points: -12 });
  }
  if (eligible && isTooLowOpen) {
    penalties.push({ key: "self_weak_open", label: "自身大幅低开(<-3%)走弱", points: -15 });
  }

  const isNonMainline = Boolean(focusMeta?.isNonMainline);
  if (eligible && isNonMainline) {
    penalties.push({ key: "non_mainline", label: "非当前市场活跃主线（不进S/A）", points: 0 });
  }

  const rawTotal = bearScore + bullScore + selfScore + watchBaseScore;
  const penaltyPoints = penalties.reduce((sum, p) => sum + p.points, 0);
  const totalScore = eligible ? clamp(rawTotal + penaltyPoints, 0, 100) : clamp(bearScore + bullScore + watchBaseScore, 0, 100);
  const hasHardRisk = penalties.some((p) => p.key === "core_bear_nuke" || p.key === "self_weak_open");

  let grade = "C";
  let gradeLabel = "放弃回避";
  if (!eligible) {
    grade = "SKIP";
    gradeLabel = isOneWordOpen ? "一字不参与" : `高开>${MAX_OPEN_PCT}%不参与`;
  } else if (isNonMainline) {
    if (totalScore >= 55) {
      grade = "B";
      gradeLabel = "非主线观察";
    }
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

  return {
    code,
    name,
    eligible,
    isNonMainline,
    filterReason,
    totalScore,
    grade,
    gradeLabel,
    hasHardRisk,
    openPct: openPct !== null ? round(openPct, 2) : null,
    openPrice: tQuote && Number.isFinite(tQuote.open) ? round(tQuote.open, 2) : null,
    watchScore,
    watchGrade: candidate?.grade || "",
    patternType: candidate?.patternType || "",
    patternLabel: candidate?.patternLabel || "",
    topics: candidate?.topics || [],
    sectorHint: candidate?.sectorHint || "",
    circMvYi: candidate?.metrics?.circMvYi ?? null,
    dimensions: {
      bearRecovery: {
        score: bearScore,
        max: 30,
        label: "空头弱转强",
        detail: bearLabel,
        noBearConsistency,
        usingRelativeBears,
        avgOpenPct: bearAvgOpenPct !== null ? round(bearAvgOpenPct, 2) : null,
        weightedNormOpen: bearWeightedNormOpen !== null ? round(bearWeightedNormOpen, 3) : null,
      },
      bullResonance: {
        score: bullScore,
        max: 25,
        label: "多头高开",
        detail: bullLabel,
        avgOpenPct: bullAvgOpenPct !== null ? round(bullAvgOpenPct, 2) : null,
        redRatioPct: bullRedRatio !== null ? round(bullRedRatio * 100, 0) : null,
      },
      selfAuction: {
        score: selfScore,
        max: 25,
        label: "自身竞价",
        detail: !eligible
          ? filterReason
          : isTooLowOpen
            ? `${openPct.toFixed(2)}% < ${MIN_OPEN_PCT}%（记0分） · ${selfVolLabel}`
            : `${openPct >= 0 ? "+" : ""}${openPct.toFixed(2)}% · ${selfVolLabel}`,
        volMode: volMeta?.mode || "open_only",
        volRatio: Number.isFinite(volMeta?.ratio) ? round(volMeta.ratio, 4) : null,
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
      totalBearCount: usingRelativeBears ? cleanRelativeBears.length : cleanBears.length,
      selectedBearCount: bearPeers.length,
      usingRelativeBears,
      focusMeta: focusMeta || null,
      totalBullCount: cleanBulls.length,
      selectedBullCount: bullPeers.length,
      topBears: bearPeers,
      topBulls: bullPeers,
      noBearConsistency,
    },
    outcome,
  };
}

function calcBucket(label, key, items) {
  const withOutcome = items.filter((x) => x.outcome);
  const count = withOutcome.length;
  if (!count) {
    return {
      key,
      label,
      count: items.length,
      outcomeCount: 0,
      promoteCount: 0,
      promoteRate: null,
      avgOpenToClosePct: null,
      dayWinRate: null,
      t1SampleCount: 0,
      avgNextOpenPnlPct: null,
      nextOpenWinRate: null,
      avgNextHighPnlPct: null,
      avgNextClosePnlPct: null,
    };
  }
  const promoteCount = withOutcome.filter((x) => x.outcome.promotedTo2Board).length;
  const dayWins = withOutcome.filter((x) => x.outcome.openToClosePct > 0).length;
  const avgOpenToClose = withOutcome.reduce((s, x) => s + (x.outcome.openToClosePct || 0), 0) / count;

  const withT1 = withOutcome.filter((x) => x.outcome.hasT1);
  const t1Count = withT1.length;
  const avgNextOpen = t1Count ? withT1.reduce((s, x) => s + (x.outcome.nextOpenPnlPct || 0), 0) / t1Count : null;
  const nextOpenWins = t1Count ? withT1.filter((x) => x.outcome.nextOpenPnlPct > 0).length : 0;
  const avgNextHigh = t1Count ? withT1.reduce((s, x) => s + (x.outcome.nextHighPnlPct || 0), 0) / t1Count : null;
  const avgNextClose = t1Count ? withT1.reduce((s, x) => s + (x.outcome.nextClosePnlPct || 0), 0) / t1Count : null;

  return {
    key,
    label,
    count: items.length,
    outcomeCount: count,
    promoteCount,
    promoteRate: round((promoteCount / count) * 100, 1),
    avgOpenToClosePct: round(avgOpenToClose, 2),
    dayWinRate: round((dayWins / count) * 100, 1),
    t1SampleCount: t1Count,
    avgNextOpenPnlPct: avgNextOpen !== null ? round(avgNextOpen, 2) : null,
    nextOpenWinRate: t1Count ? round((nextOpenWins / t1Count) * 100, 1) : null,
    avgNextHighPnlPct: avgNextHigh !== null ? round(avgNextHigh, 2) : null,
    avgNextClosePnlPct: avgNextClose !== null ? round(avgNextClose, 2) : null,
  };
}

/**
 * 汇总回测各分级桶的二板晋级率、当日开盘买盈亏与次日溢价表现。
 */
export function summarizeBacktestBuckets(records = []) {
  const sItems = records.filter((r) => r.eligible && r.grade === "S");
  const aItems = records.filter((r) => r.eligible && r.grade === "A");
  const saItems = records.filter((r) => r.eligible && (r.grade === "S" || r.grade === "A"));
  const bItems = records.filter((r) => r.eligible && r.grade === "B");
  const cItems = records.filter((r) => r.eligible && r.grade === "C");
  const skipItems = records.filter((r) => !r.eligible && r.openPct !== null);
  const allEligible = records.filter((r) => r.eligible);

  return [
    calcBucket("S+A 合计（可买入）", "SA", saItems),
    calcBucket("S 级（≥80 强共振）", "S", sItems),
    calcBucket("A 级（68~79 可介入）", "A", aItems),
    calcBucket("B 级（55~67 观察）", "B", bItems),
    calcBucket("C 级（<55 或风控回避）", "C", cItems),
    calcBucket(`全部可买（≤${MAX_OPEN_PCT}%）`, "ALL_ELIGIBLE", allEligible),
    calcBucket(`高开>${MAX_OPEN_PCT}%/一字（未参与对照）`, "SKIP", skipItems),
  ];
}
