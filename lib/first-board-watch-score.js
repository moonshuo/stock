import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";

const MAIN_BOARD_PATTERN = /^(?:600|601|603|605|000|001|002|003)\d{3}$/;
const LIMIT_UP_PCT = 9.5;
const MIN_BARS_REQUIRED = 40;
const MIN_CIRC_MV_YI = 25;
const MAX_CIRC_MV_YI = 300;

export const WATCH_SCORE_VERSION = "1.1";

export function isMainBoardCode(code) {
  return MAIN_BOARD_PATTERN.test(normalizeCode(code));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mean(values) {
  const usable = values.filter((v) => Number.isFinite(v));
  if (!usable.length) return null;
  return usable.reduce((sum, v) => sum + v, 0) / usable.length;
}

function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function rollingMean(values, idx, window) {
  if (idx + 1 < window) return null;
  let sum = 0;
  let count = 0;
  for (let i = idx - window + 1; i <= idx; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) {
      sum += v;
      count += 1;
    }
  }
  return count === window ? sum / window : null;
}

/**
 * 归一化日线序列：
 * 1) 按日期升序排序并去重；
 * 2) 自动识别历史 Parquet 中成交量「手」与「股」混用的情况，统一转换为「股」；
 * 3) 计算涨跌幅、换手率以及 MA5/10/20/30 均价与均量。
 */
export function normalizeDailyBars(rawBars = [], circShares = null) {
  const byDate = new Map();
  for (const raw of rawBars || []) {
    const dateStr = String(raw?.date || "").replace(/-/g, "");
    if (!/^\d{8}$/.test(dateStr)) continue;
    const open = Number(raw.open);
    const high = Number(raw.high);
    const low = Number(raw.low);
    const close = Number(raw.close);
    const preClose = Number(raw.preClose ?? raw.pre_close);
    const vol = Number(raw.vol);
    const amt = Number(raw.amt ?? raw.amount) || 0;
    if (![open, high, low, close, preClose].every((v) => Number.isFinite(v) && v > 0)) continue;
    if (!Number.isFinite(vol) || vol < 0) continue;
    byDate.set(dateStr, {
      date: `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`,
      compact: dateStr,
      open,
      high,
      low,
      close,
      preClose,
      rawVol: vol,
      amt,
    });
  }

  const bars = [...byDate.values()].sort((a, b) => a.compact.localeCompare(b.compact));
  if (!bars.length) return [];

  // 第一遍：根据有成交额的日期判断成交量单位（手 vs 股）
  const normalizedVols = bars.map((bar) => {
    if (bar.amt > 0 && bar.rawVol > 0 && bar.close > 0) {
      const impliedPrice = bar.amt / bar.rawVol;
      if (impliedPrice / bar.close >= 40) return bar.rawVol * 100;
      return bar.rawVol;
    }
    return null;
  });

  const knownPositiveVols = normalizedVols.filter((v) => Number.isFinite(v) && v > 0);
  const medianKnownVol = median(knownPositiveVols);

  // 第二遍：对 amt === 0 的交易日做保守单位判定
  const shares = Number.isFinite(circShares) && circShares > 0 ? circShares : null;
  for (let i = 0; i < bars.length; i += 1) {
    if (normalizedVols[i] !== null) continue;
    const rawVol = bars[i].rawVol;
    if (rawVol <= 0) {
      normalizedVols[i] = 0;
      continue;
    }
    if (shares && rawVol / shares < 0.0005 && medianKnownVol && medianKnownVol / rawVol >= 40) {
      normalizedVols[i] = rawVol * 100;
    } else if (!shares && medianKnownVol && medianKnownVol / rawVol >= 40) {
      normalizedVols[i] = rawVol * 100;
    } else {
      normalizedVols[i] = rawVol;
    }
  }

  const closes = bars.map((b) => b.close);
  return bars.map((bar, idx) => {
    const vol = normalizedVols[idx];
    const pct = ((bar.close - bar.preClose) / bar.preClose) * 100;
    const openPct = ((bar.open - bar.preClose) / bar.preClose) * 100;
    const amplitudePct = ((bar.high - bar.low) / bar.preClose) * 100;
    const upperShadowPct = ((bar.high - Math.max(bar.open, bar.close)) / bar.preClose) * 100;
    const bodyPct = ((bar.close - bar.open) / bar.preClose) * 100;
    const turnoverPct = shares ? (vol / shares) * 100 : null;
    return {
      date: bar.date,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      preClose: bar.preClose,
      vol,
      amt: bar.amt,
      pct,
      openPct,
      amplitudePct,
      upperShadowPct,
      bodyPct,
      turnoverPct,
      ma5: rollingMean(closes, idx, 5),
      ma10: rollingMean(closes, idx, 10),
      ma20: rollingMean(closes, idx, 20),
      ma30: rollingMean(closes, idx, 30),
      maVol5: rollingMean(normalizedVols, idx, 5),
      maVol10: rollingMean(normalizedVols, idx, 10),
      maVol20: rollingMean(normalizedVols, idx, 20),
      maVol30: rollingMean(normalizedVols, idx, 30),
    };
  });
}

function evaluatePatternB(bars, todayIdx) {
  const today = bars[todayIdx];
  const masToday = [today.ma5, today.ma10, today.ma20, today.ma30].filter(Number.isFinite);
  const aboveCountToday = masToday.filter((ma) => today.close >= ma).length;
  const searchStart = Math.max(5, todayIdx - 20);
  const searchEnd = todayIdx - 4;

  let best = { score: 0, detail: "近 20 日无明显前期启动波段", launchDate: null, launchType: null, consolidationDays: 0, boxAmplitudePct: null };

  for (let launchIdx = searchEnd; launchIdx >= searchStart; launchIdx -= 1) {
    const lb = bars[launchIdx];
    const isLimitLaunch = lb.pct >= LIMIT_UP_PCT;
    const isBigBullLaunch = !isLimitLaunch && lb.pct >= 5.5 && lb.maVol20 && lb.vol > lb.maVol20 * 1.3;
    if (!isLimitLaunch && !isBigBullLaunch) continue;

    const consDays = todayIdx - launchIdx - 1;
    if (consDays < 3 || consDays > 18) continue;

    // 整理期（不含启动日与今日）
    let minConsClose = Infinity;
    let maxConsClose = -Infinity;
    for (let i = launchIdx + 1; i < todayIdx; i += 1) {
      if (bars[i].close < minConsClose) minConsClose = bars[i].close;
      if (bars[i].close > maxConsClose) maxConsClose = bars[i].close;
    }

    // 启动前 5 日最低价（含启动日开盘/最低）
    let preLaunchLow = Infinity;
    for (let i = Math.max(0, launchIdx - 5); i <= launchIdx; i += 1) {
      if (bars[i].low < preLaunchLow) preLaunchLow = bars[i].low;
    }

    const boxAmplitudePct = minConsClose > 0 ? ((maxConsClose - minConsClose) / minConsClose) * 100 : 999;
    let score = 0;
    const notes = [];

    // 1) 前期启动强度：首板激活（10 分，最高优先级）/ 放量大阳启动（7 分）
    if (isLimitLaunch) {
      score += 10;
      notes.push(`${lb.date} 首板激活`);
    } else {
      score += 7;
      notes.push(`${lb.date} 大阳启动`);
    }

    // 2) 整理期不破启动前低点（4 分）
    if (minConsClose >= preLaunchLow * 0.99) {
      score += 4;
      notes.push(`整理 ${consDays} 日未破前低`);
    } else if (minConsClose >= preLaunchLow * 0.95) {
      score += 2;
    }

    // 3) 整理箱体振幅收敛（2 分）
    if (boxAmplitudePct <= 18) {
      score += 2;
    } else if (boxAmplitudePct <= 24) {
      score += 1;
    }

    // 4) 今日突破整理期最高收盘价（4 分）
    if (today.close > maxConsClose) {
      score += 4;
      notes.push("突破整理上沿");
    } else if (today.close >= maxConsClose * 0.98) {
      score += 2;
    }

    // 5) 均线站稳（3 分）
    if (masToday.length === 4 && aboveCountToday === 4) {
      score += 3;
    } else if (aboveCountToday >= 3) {
      score += 2;
    }

    // 6) 均线走平或初步多头（2 分）
    if (today.ma5 && today.ma10 && today.ma20 && today.ma30) {
      if (today.ma5 >= today.ma20 * 0.98 && today.ma10 >= today.ma30 * 0.96) {
        score += 2;
      }
    }

    if (score > best.score) {
      best = {
        score: Math.min(25, score),
        detail: notes.join("，") || "启动后横盘蓄势突破",
        launchDate: lb.date,
        launchType: isLimitLaunch ? "limit_up" : "big_bull",
        consolidationDays: consDays,
        boxAmplitudePct: round(boxAmplitudePct, 1),
      };
    }
  }

  return best;
}

function evaluatePatternA(bars, todayIdx) {
  const today = bars[todayIdx];
  const prev = bars[todayIdx - 1];
  const prevMas = [prev.ma5, prev.ma10, prev.ma20, prev.ma30].filter(Number.isFinite);
  const todayMas = [today.ma5, today.ma10, today.ma20, today.ma30].filter(Number.isFinite);

  let score = 0;
  const notes = [];

  // 1) 昨日四线粘合度（9 分）
  let maSpreadPct = null;
  if (prevMas.length === 4 && prev.close > 0) {
    const maxMa = Math.max(...prevMas);
    const minMa = Math.min(...prevMas);
    maSpreadPct = ((maxMa - minMa) / prev.close) * 100;
    if (maSpreadPct <= 5) {
      score += 9;
      notes.push(`均线高度粘合(${maSpreadPct.toFixed(1)}%)`);
    } else if (maSpreadPct <= 8) {
      score += 7;
      notes.push(`均线走平粘合(${maSpreadPct.toFixed(1)}%)`);
    } else if (maSpreadPct <= 12) {
      score += 4;
      notes.push(`均线收敛(${maSpreadPct.toFixed(1)}%)`);
    }
  }

  // 2) 一阳穿多线突破（9 分）
  const aboveToday = todayMas.filter((ma) => today.close >= ma).length;
  const abovePrev = prevMas.filter((ma) => prev.close >= ma).length;
  if (todayMas.length === 4 && aboveToday === 4 && abovePrev < 4) {
    score += 9;
    notes.push("一阳穿四线");
  } else if (todayMas.length === 4 && aboveToday === 4) {
    score += 6;
    notes.push("站稳四条均线");
  } else if (aboveToday >= 3) {
    score += 5;
    notes.push(`站上 ${aboveToday} 条均线`);
  }

  // 3) 底部重心抬高与阳线占优（4 分）
  const low5 = Math.min(...bars.slice(Math.max(0, todayIdx - 5), todayIdx).map((b) => b.low));
  const low20 = Math.min(...bars.slice(Math.max(0, todayIdx - 20), todayIdx).map((b) => b.low));
  if (low20 > 0 && low5 > low20 * 1.01) {
    score += 2;
    notes.push("重心抬高");
  }
  const bull10 = bars.slice(Math.max(0, todayIdx - 10), todayIdx).filter((b) => b.close >= b.open).length;
  if (bull10 >= 5) {
    score += 2;
  }

  return {
    score: Math.min(22, score),
    maSpreadPct: round(maSpreadPct, 1),
    detail: notes.join("，") || "底部均线初起突破",
  };
}

export function scoreWatchCandidate({
  code,
  name = "",
  bars = [],
  circMvYi = null,
  sectorAssist = { maxGroupLimitUps: 1, label: "独立首板" },
} = {}) {
  const normCode = normalizeCode(code);
  const stockName = String(name || "").trim() || normCode;

  if (!isMainBoardCode(normCode)) {
    return { code: normCode, name: stockName, eligible: false, filterReason: "非主板股票" };
  }
  if (isStStockName(stockName)) {
    return { code: normCode, name: stockName, eligible: false, filterReason: "ST / 退市风险股" };
  }
  if (!Array.isArray(bars) || bars.length < MIN_BARS_REQUIRED) {
    return { code: normCode, name: stockName, eligible: false, filterReason: `历史日线不足 ${MIN_BARS_REQUIRED} 天（次新或数据缺失）` };
  }

  const todayIdx = bars.length - 1;
  const today = bars[todayIdx];
  const prev = bars[todayIdx - 1];

  if (!(today.pct >= LIMIT_UP_PCT)) {
    return { code: normCode, name: stockName, eligible: false, filterReason: "当日未达主板涨停" };
  }
  if (prev.pct >= LIMIT_UP_PCT) {
    return { code: normCode, name: stockName, eligible: false, filterReason: "连板股（非首板）" };
  }
  if (!Number.isFinite(circMvYi) || circMvYi <= 0) {
    return { code: normCode, name: stockName, eligible: false, filterReason: "流通市值数据暂缺" };
  }
  if (circMvYi < MIN_CIRC_MV_YI || circMvYi > MAX_CIRC_MV_YI) {
    return {
      code: normCode,
      name: stockName,
      eligible: false,
      filterReason: `流通市值 ${circMvYi.toFixed(1)} 亿不在 ${MIN_CIRC_MV_YI}~${MAX_CIRC_MV_YI} 亿区间`,
    };
  }

  // 注：按用户要求，此处暂不加入“排除高位加速股”硬性淘汰门槛。

  // --- 维度 1：低位安全边际（25 分） ---
  const win60 = bars.slice(Math.max(0, todayIdx - 59), todayIdx + 1);
  const low60 = Math.min(...win60.map((b) => b.low));
  const high60Before = Math.max(...bars.slice(Math.max(0, todayIdx - 59), todayIdx).map((b) => b.high));
  const prevGainFromLow60 = low60 > 0 ? ((prev.close - low60) / low60) * 100 : 0;
  const span60 = low60 > 0 ? high60Before / low60 : 1;

  let lowPosScore = 0;
  if (prevGainFromLow60 >= 5 && prevGainFromLow60 <= 25) lowPosScore = 15;
  else if (prevGainFromLow60 >= 0 && prevGainFromLow60 < 5) lowPosScore = 12;
  else if (prevGainFromLow60 > 25 && prevGainFromLow60 <= 35) lowPosScore = 10;
  else if (prevGainFromLow60 > 35 && prevGainFromLow60 <= 50) lowPosScore = 5;

  let pullbackScore = 0;
  if (span60 >= 1.25) pullbackScore += 6;
  else if (span60 >= 1.18) pullbackScore += 4;
  else if (span60 >= 1.12) pullbackScore += 2;

  if (today.close <= high60Before * 1.08) pullbackScore += 4;
  else if (today.close <= high60Before * 1.18) pullbackScore += 2;

  const positionTotal = lowPosScore + pullbackScore;

  // --- 维度 2：底部先期量能启动（25 分） ---
  const baseStart = Math.max(0, todayIdx - 35);
  const baseEnd = Math.max(baseStart + 5, todayIdx - 14);
  const baseVol = median(bars.slice(baseStart, baseEnd).map((b) => b.vol)) || 0;
  const recentVol5 = mean(bars.slice(Math.max(0, todayIdx - 5), todayIdx).map((b) => b.vol)) || 0;
  const recentVol10 = mean(bars.slice(Math.max(0, todayIdx - 10), todayIdx).map((b) => b.vol)) || 0;
  const recentVolMax = Math.max(recentVol5, recentVol10);
  const volStepRatio = baseVol > 0 ? recentVolMax / baseVol : null;

  let stepScore = 0;
  if (Number.isFinite(volStepRatio)) {
    if (volStepRatio >= 1.3 && volStepRatio <= 2.8) stepScore = 11;
    else if ((volStepRatio >= 1.15 && volStepRatio < 1.3) || (volStepRatio > 2.8 && volStepRatio <= 3.8)) stepScore = 7;
    else if ((volStepRatio >= 1.0 && volStepRatio < 1.15) || (volStepRatio > 3.8 && volStepRatio <= 5.0)) stepScore = 3;
  }

  const last10 = bars.slice(Math.max(0, todayIdx - 10), todayIdx);
  const upVols = last10.filter((b) => b.close >= b.open).map((b) => b.vol);
  const downVols = last10.filter((b) => b.close < b.open).map((b) => b.vol);
  const upDownVolRatio = downVols.length ? (mean(upVols) || 0) / (mean(downVols) || 1) : (upVols.length ? 2 : 0);
  let bullVolScore = 0;
  if (upDownVolRatio >= 1.15) bullVolScore = 4;
  else if (upDownVolRatio >= 1.0) bullVolScore = 2;

  const recent16 = bars.slice(Math.max(0, todayIdx - 16), todayIdx);
  const earlier14 = bars.slice(Math.max(0, todayIdx - 30), Math.max(0, todayIdx - 16));
  const activeRecent16 = recent16.filter((b) => b.maVol30 && b.vol > b.maVol30 * 1.15).length;
  const activeEarlier14 = earlier14.filter((b) => b.maVol30 && b.vol > b.maVol30 * 1.15).length;
  let freshnessScore = 2;
  if (activeRecent16 >= 2 && activeRecent16 <= 14 && activeRecent16 >= activeEarlier14) {
    freshnessScore = 10;
  } else if (activeRecent16 >= 1 && activeRecent16 <= 15) {
    freshnessScore = 6;
  }

  const volumeTotal = stepScore + bullVolScore + freshnessScore;

  // --- 维度 3：形态结构匹配（25 分，B 最高优先级） ---
  const patternB = evaluatePatternB(bars, todayIdx);
  const patternA = evaluatePatternA(bars, todayIdx);
  let patternType = "NONE";
  let patternLabel = "常规低位首板";
  let patternDetail = "";
  let patternTotal = 0;
  if (patternB.score >= patternA.score && patternB.score >= 12) {
    patternType = "B";
    patternLabel = patternB.launchType === "limit_up" ? "形态B · 双首板蓄势突破" : "形态B · 启动后横盘再突破";
    patternDetail = patternB.detail;
    patternTotal = patternB.score;
  } else if (patternA.score > 0) {
    patternType = "A";
    patternLabel = "形态A · 底部初起一阳穿线";
    patternDetail = patternA.detail;
    patternTotal = patternA.score;
  }

  // --- 维度 4：今日首板量价质量（15 分） ---
  const volRatio5 = recentVol5 > 0 ? today.vol / recentVol5 : null;
  let volRatioScore = 0;
  if (Number.isFinite(volRatio5)) {
    if (volRatio5 >= 1.2 && volRatio5 <= 2.6) volRatioScore = 9;
    else if ((volRatio5 >= 1.0 && volRatio5 < 1.2) || (volRatio5 > 2.6 && volRatio5 <= 3.3)) volRatioScore = 6;
    else if ((volRatio5 >= 0.8 && volRatio5 < 1.0) || (volRatio5 > 3.3 && volRatio5 <= 4.0)) volRatioScore = 3;
  }

  const isOneWord = today.open >= today.high - 0.001 && today.low >= today.high - 0.001;
  let candleScore = 0;
  if (!isOneWord && today.openPct >= -2 && today.openPct <= 4 && today.bodyPct >= 5) {
    candleScore = 6;
  } else if (!isOneWord && today.openPct >= -4 && today.openPct <= 7) {
    candleScore = 3;
  }

  const qualityTotal = volRatioScore + candleScore;

  // --- 维度 5：板块/题材强弱（10 分） ---
  const maxGroupLimitUps = Math.max(1, Number(sectorAssist?.maxGroupLimitUps) || 1);
  let sectorTotal = 3;
  if (maxGroupLimitUps >= 4) sectorTotal = 10;
  else if (maxGroupLimitUps === 3) sectorTotal = 8;
  else if (maxGroupLimitUps === 2) sectorTotal = 6;

  // --- 风险扣分项 ---
  const penalties = [];
  if (isOneWord) {
    penalties.push({ key: "one_word", label: "一字涨停板", points: -15 });
  }
  const hasRecentTrapBar = bars.slice(Math.max(0, todayIdx - 5), todayIdx).some((b) => {
    if (b.pct <= -9.5) return true;
    if (b.pct <= -7 && b.maVol20 && b.vol > b.maVol20 * 1.5) return true;
    if (b.pct <= -2 && b.upperShadowPct >= 4 && b.maVol20 && b.vol > b.maVol20 * 1.8) return true;
    return false;
  });
  if (hasRecentTrapBar) {
    penalties.push({ key: "recent_trap", label: "近5日跌停/爆量长上影阴线", points: -12 });
  }
  if (Number.isFinite(today.turnoverPct) && today.turnoverPct > 20 && Number.isFinite(volRatio5) && volRatio5 > 3.5) {
    penalties.push({ key: "overheated", label: "高换手爆量分歧", points: -10 });
  }
  if (today.amplitudePct > 15) {
    penalties.push({ key: "wide_amp", label: `当日大振幅(${today.amplitudePct.toFixed(1)}%)`, points: -6 });
  }

  const penaltyTotal = penalties.reduce((sum, p) => sum + Math.abs(p.points), 0);
  const rawTotal = positionTotal + volumeTotal + patternTotal + qualityTotal + sectorTotal;
  const totalScore = clamp(Math.round(rawTotal - penaltyTotal), 0, 100);
  const grade = totalScore >= 80 ? "A" : totalScore >= 65 ? "B" : "C";

  return {
    code: normCode,
    name: stockName,
    eligible: true,
    grade,
    gradeLabel: grade === "A" ? "A级重点观察" : grade === "B" ? "B级备选观察" : "未入选",
    totalScore,
    rawTotal,
    penaltyTotal,
    penalties,
    patternType,
    patternLabel,
    patternDetail,
    dimensions: {
      position: { score: positionTotal, max: 25, lowPosScore, pullbackScore },
      volume: { score: volumeTotal, max: 25, stepScore, bullVolScore, freshnessScore },
      pattern: { score: patternTotal, max: 25, patternBScore: patternB.score, patternAScore: patternA.score },
      quality: { score: qualityTotal, max: 15, volRatioScore, candleScore },
      sector: { score: sectorTotal, max: 10, maxGroupLimitUps, label: sectorAssist?.label || "独立首板" },
    },
    metrics: {
      date: today.date,
      close: round(today.close, 2),
      pct: round(today.pct, 2),
      openPct: round(today.openPct, 2),
      amplitudePct: round(today.amplitudePct, 2),
      circMvYi: round(circMvYi, 2),
      turnoverPct: round(today.turnoverPct, 2),
      volRatio5: round(volRatio5, 2),
      volStepRatio: round(volStepRatio, 2),
      upDownVolRatio: round(upDownVolRatio, 2),
      activeRecent16,
      activeEarlier14,
      prevGainFromLow60: round(prevGainFromLow60, 1),
      span60: round(span60, 2),
      high60Before: round(high60Before, 2),
      low60: round(low60, 2),
      barsCount: bars.length,
    },
  };
}
