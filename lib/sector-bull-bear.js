import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { normalizeDailyBars } from "./first-board-watch-score.js";

export const BULL_BEAR_VERSION = "1.3";
export const EXCLUDED_TOPIC_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);
export const SPECULATIVE_GROUP_WEIGHT = 1.0;
export const INDUSTRY_GROUP_WEIGHT = 0.78;
export const MIN_INDUSTRY_RELEVANCE = 0.8;
const MAX_UNVERIFIED_CONCEPT_SIZE = 120;

const DEFAULT_MIN_SCORE = 50;
const DEFAULT_MAX_ITEMS = 20;

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function roundPrice2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * 判断涨跌幅板幅：
 * 创业板(300/301)/科创板(688/689) -> 20%（含 ST，A 股双创 ST 仍为 20%）
 * 北交所(8/4/920) -> 30%
 * 主板(60/00) -> 默认 10%；若为 ST 且传入历史 K 线中从未突破 ±5.4%，则按 5% 计算
 */
export function getLimitRatioPct(code, name = "", bars = null) {
  const norm = normalizeCode(code);
  if (/^(?:300|301|688|689)\d{3}$/.test(norm)) return 20;
  if (/^(?:4\d{5}|8\d{5}|920\d{3})$/.test(norm)) return 30;
  if (isStStockName(name)) {
    if (Array.isArray(bars) && bars.length) {
      const exceeded5 = bars.some((b) => {
        if (!b || !Number.isFinite(b.preClose) || b.preClose <= 0) return false;
        const hiPct = Math.abs(((b.high - b.preClose) / b.preClose) * 100);
        const loPct = Math.abs(((b.low - b.preClose) / b.preClose) * 100);
        const clPct = Math.abs(((b.close - b.preClose) / b.preClose) * 100);
        return Math.max(hiPct, loPct, clPct) > 5.4;
      });
      if (exceeded5) return 10;
    }
    return 5;
  }
  return 10;
}

export function isPriceLimitUp(price, preClose, ratioPct = 10) {
  if (!Number.isFinite(price) || !Number.isFinite(preClose) || preClose <= 0) return false;
  const limitPrice = roundPrice2(preClose * (1 + ratioPct / 100));
  if (price >= limitPrice - 0.015) return true;
  const pct = ((price - preClose) / preClose) * 100;
  return pct >= ratioPct - 0.25;
}

export function isPriceLimitDown(price, preClose, ratioPct = 10) {
  if (!Number.isFinite(price) || !Number.isFinite(preClose) || preClose <= 0) return false;
  const limitPrice = roundPrice2(preClose * (1 - ratioPct / 100));
  if (price <= limitPrice + 0.015) return true;
  const pct = ((price - preClose) / preClose) * 100;
  return pct <= -ratioPct + 0.25;
}

function formatTsToCst(rawTs) {
  const num = Number(rawTs);
  if (!Number.isFinite(num) || num <= 0) return null;
  const ms = num > 1e12 ? num : num * 1000;
  const shifted = new Date(ms + 8 * 3600 * 1000);
  const hh = shifted.getUTCHours();
  const mm = shifted.getUTCMinutes();
  const ss = shifted.getUTCSeconds();
  return {
    str: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`,
    minuteOfDay: hh * 60 + mm + ss / 60,
  };
}

/**
 * 解析首次封板时间与封板质量：
 * 1) 优先同花顺涨停池 first_limit_up_time (Unix 秒时间戳, UTC+8)
 * 2) 其次回退至本地 data/intraday_5m 5 分钟分时
 */
export function parseSealTimeInfo(thsItem = null, intradayBars = null, preClose = null, ratioPct = 10) {
  const result = {
    sealTimeStr: null,
    sealMinute: null,
    lastSealTimeStr: null,
    openNum: null,
    limitUpType: "",
    highDays: "",
    orderAmountYi: null,
    circMvYi: null,
    turnoverPct: null,
    reasonType: "",
    source: null,
  };

  if (thsItem && typeof thsItem === "object") {
    const firstTs = formatTsToCst(thsItem.first_limit_up_time);
    const lastTs = formatTsToCst(thsItem.last_limit_up_time);
    if (firstTs) {
      result.sealTimeStr = firstTs.str;
      result.sealMinute = round(firstTs.minuteOfDay, 2);
      result.source = "ths";
    }
    if (lastTs) result.lastSealTimeStr = lastTs.str;
    if (Number.isFinite(Number(thsItem.open_num))) result.openNum = Number(thsItem.open_num);
    result.limitUpType = String(thsItem.limit_up_type || "").trim();
    result.highDays = String(thsItem.high_days || "").trim();
    if (Number.isFinite(Number(thsItem.order_amount)) && Number(thsItem.order_amount) > 0) {
      result.orderAmountYi = round(Number(thsItem.order_amount) / 1e8, 2);
    }
    if (Number.isFinite(Number(thsItem.currency_value)) && Number(thsItem.currency_value) > 0) {
      result.circMvYi = round(Number(thsItem.currency_value) / 1e8, 1);
    }
    if (Number.isFinite(Number(thsItem.turnover_rate))) {
      result.turnoverPct = round(Number(thsItem.turnover_rate), 2);
    }
    result.reasonType = String(thsItem.reason_type || "").trim();
  }

  if (result.sealMinute === null && Array.isArray(intradayBars) && intradayBars.length && Number.isFinite(preClose) && preClose > 0) {
    const limitPrice = roundPrice2(preClose * (1 + ratioPct / 100));
    for (const bar of intradayBars) {
      const hi = Number(bar?.high);
      const cl = Number(bar?.close);
      if ((Number.isFinite(hi) && hi >= limitPrice - 0.015) || (Number.isFinite(cl) && cl >= limitPrice - 0.015)) {
        const tm = String(bar?.time || "").match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
        if (tm) {
          const hh = Number(tm[1]);
          const mm = Number(tm[2]);
          const ss = Number(tm[3] || 0);
          result.sealTimeStr = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
          result.sealMinute = round(hh * 60 + mm + ss / 60, 2);
          result.source = "intraday_5m";
          break;
        }
      }
    }
  }

  return result;
}

/**
 * 构建统一「分层加权并集池」索引：
 * 1) 炒作题材层（自定义题材 + 关联概念全量成分股）：权重 ×1.00（满权重）
 * 2) 静态主业层（产业分类 relevance_score >= 0.8）：权重 ×0.78（降权拉开差距）
 * 3) 低关联副业（relevance_score < 0.8）：直接剔除（仅当该股既无题材又无高关联主业时兜底保留最高分主业）
 */
export function buildUnifiedSectorIndex(topicsData, sectorMapData, conceptRegistryData = null) {
  const codeToGroupKeys = new Map();
  const groupToCodes = new Map();
  const groupMeta = new Map();
  const codeToName = new Map();

  const registerMember = (groupKey, type, label, rawCode, weight = SPECULATIVE_GROUP_WEIGHT) => {
    const code = normalizeCode(rawCode);
    if (!/^\d{6}$/.test(code)) return;
    if (!groupToCodes.has(groupKey)) {
      groupToCodes.set(groupKey, new Set());
      groupMeta.set(groupKey, {
        key: groupKey,
        type,
        label,
        weight,
        tier: type === "topic" ? "speculative" : "industry",
      });
    }
    groupToCodes.get(groupKey).add(code);
    if (!codeToGroupKeys.has(code)) codeToGroupKeys.set(code, new Set());
    codeToGroupKeys.get(code).add(groupKey);
  };

  // 1) 自定义题材库（满权重 ×1.00），同时记录明确归属的根题材以做跨题材排他保护
  const activeTopicTitles = new Set();
  const explicitTopicsByCode = new Map();
  for (const root of topicsData?.topics || []) {
    if (!root || root.dynamic) continue;
    const title = String(root.title || "").trim();
    if (!title || EXCLUDED_TOPIC_TITLES.has(title)) continue;
    activeTopicTitles.add(title);
    const groupKey = `topic:${title}`;
    const walk = (node) => {
      if (!node) return;
      if (node.node_type === "stock" && node.stock_code) {
        const code = normalizeCode(node.stock_code);
        registerMember(groupKey, "topic", title, code, SPECULATIVE_GROUP_WEIGHT);
        if (!explicitTopicsByCode.has(code)) explicitTopicsByCode.set(code, new Set());
        explicitTopicsByCode.get(code).add(title);
        if (node.stock_name && !codeToName.has(code)) {
          codeToName.set(code, String(node.stock_name).trim());
        }
      }
      for (const child of node.children || []) walk(child);
    };
    walk(root);
  }

  // 1.1) 合并概念库时【仅消费高相关核心股 highRelCodes】+ 跨题材排他保护（彻底杜绝 600 股大筐污染）
  const conceptsObj = conceptRegistryData?.concepts && typeof conceptRegistryData.concepts === "object"
    ? conceptRegistryData.concepts
    : {};
  const linksObj = conceptRegistryData?.topicConceptLinks && typeof conceptRegistryData.topicConceptLinks === "object"
    ? conceptRegistryData.topicConceptLinks
    : {};

  const pickPureConceptCodes = (entry) => {
    if (!entry) return [];
    if (Array.isArray(entry.highRelCodes)) return entry.highRelCodes;
    if (Array.isArray(entry.codes) && entry.codes.length <= MAX_UNVERIFIED_CONCEPT_SIZE) {
      return entry.codes;
    }
    return [];
  };

  const canAttachViaConcept = (rawCode, topicTitle) => {
    const code = normalizeCode(rawCode);
    const owned = explicitTopicsByCode.get(code);
    // 若该股已明确归属于别的炒作题材（且不包含当前题材），不再靠概念池强行串台
    if (owned && owned.size > 0 && !owned.has(topicTitle)) return false;
    return true;
  };

  for (const [topicTitle, conceptNames] of Object.entries(linksObj)) {
    const cleanTitle = String(topicTitle || "").trim();
    if (!cleanTitle || EXCLUDED_TOPIC_TITLES.has(cleanTitle) || !Array.isArray(conceptNames)) continue;
    const groupKey = `topic:${cleanTitle}`;
    for (const cName of conceptNames) {
      const pureCodes = pickPureConceptCodes(conceptsObj[cName]);
      for (const cCode of pureCodes) {
        if (canAttachViaConcept(cCode, cleanTitle)) {
          registerMember(groupKey, "topic", cleanTitle, cCode, SPECULATIVE_GROUP_WEIGHT);
        }
      }
    }
  }
  // 同名概念补充进已有根题材（同样严格执行 highRelCodes + 排他保护）
  for (const [cName, entry] of Object.entries(conceptsObj)) {
    if (!activeTopicTitles.has(cName)) continue;
    const groupKey = `topic:${cName}`;
    const pureCodes = pickPureConceptCodes(entry);
    for (const cCode of pureCodes) {
      if (canAttachViaConcept(cCode, cName)) {
        registerMember(groupKey, "topic", cName, cCode, SPECULATIVE_GROUP_WEIGHT);
      }
    }
  }

  // 2) 静态产业分类（仅保留高关联度 >= 0.8，权重 ×0.78；低关联度副业剔除）
  for (const stock of sectorMapData?.stocks || []) {
    const code = normalizeCode(stock?.code);
    if (!/^\d{6}$/.test(code)) continue;
    if (stock?.name && !codeToName.has(code)) {
      codeToName.set(code, String(stock.name).trim());
    }
    const clsList = Array.isArray(stock?.classifications) ? stock.classifications : [];
    const scoredCls = clsList
      .map((cls) => {
        const p = String(cls?.primary_sector || stock?.primary_sector || "").trim();
        const s = String(cls?.secondary_sector || "").trim();
        const rel = Number.isFinite(Number(cls?.relevance_score)) ? Number(cls.relevance_score) : 1.0;
        return p && s ? { label: `${p}/${s}`, rel } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.rel - a.rel);

    const highRel = scoredCls.filter((c) => c.rel >= MIN_INDUSTRY_RELEVANCE);
    const hasTopic = [...(codeToGroupKeys.get(code) || [])].some((k) => k.startsWith("topic:"));
    const keepList = highRel.length > 0 ? highRel : (!hasTopic && scoredCls[0] ? [scoredCls[0]] : []);

    for (const cls of keepList) {
      registerMember(`sector:${cls.label}`, "sector", cls.label, code, INDUSTRY_GROUP_WEIGHT);
    }
  }

  const getGroupsForCode = (rawCode) => {
    const code = normalizeCode(rawCode);
    const keys = [...(codeToGroupKeys.get(code) || [])];
    return keys
      .map((k) => groupMeta.get(k))
      .filter(Boolean)
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "topic" ? -1 : 1;
        return a.label.localeCompare(b.label, "zh-Hans-CN");
      });
  };

  const getStockUnionPool = (rawCode) => {
    const code = normalizeCode(rawCode);
    const groups = getGroupsForCode(code);
    const unionCodes = new Set();
    const codeToMatchedGroups = new Map();

    for (const g of groups) {
      const members = groupToCodes.get(g.key);
      if (!members) continue;
      for (const member of members) {
        unionCodes.add(member);
        if (!codeToMatchedGroups.has(member)) codeToMatchedGroups.set(member, []);
        codeToMatchedGroups.get(member).push(g);
      }
    }
    if (!unionCodes.size && /^\d{6}$/.test(code)) {
      unionCodes.add(code);
    }
    return {
      code,
      groups,
      codes: [...unionCodes],
      codeToMatchedGroups,
    };
  };

  const getSingleGroupPool = (groupKey) => {
    const meta = groupMeta.get(groupKey);
    const members = groupToCodes.get(groupKey);
    if (!meta || !members) return null;
    const codeToMatchedGroups = new Map();
    for (const member of members) {
      codeToMatchedGroups.set(member, [meta]);
    }
    return {
      group: meta,
      groups: [meta],
      codes: [...members],
      codeToMatchedGroups,
    };
  };

  return {
    groupMeta,
    groupToCodes,
    codeToGroupKeys,
    codeToName,
    getGroupsForCode,
    getStockUnionPool,
    getSingleGroupPool,
  };
}

/**
 * 从归一化日线 + 同花顺/分时信息提取单只股票的多空评分指标。
 */
export function extractStockMetrics({
  code,
  name = "",
  rawBars = [],
  thsItem = null,
  intradayBars = null,
  fallbackAmount = 0,
}) {
  const normCode = normalizeCode(code);
  const bars = normalizeDailyBars(rawBars, null);
  if (!bars.length) return null;

  const lastIdx = bars.length - 1;
  const today = bars[lastIdx];
  const prev = lastIdx > 0 ? bars[lastIdx - 1] : null;
  const limitRatio = getLimitRatioPct(normCode, name, bars);

  const openPct = ((today.open - today.preClose) / today.preClose) * 100;
  const highPct = ((today.high - today.preClose) / today.preClose) * 100;
  const lowPct = ((today.low - today.preClose) / today.preClose) * 100;
  const pct = today.pct;

  const isLimitUp = isPriceLimitUp(today.close, today.preClose, limitRatio);
  const touchedLimitUp = isPriceLimitUp(today.high, today.preClose, limitRatio);
  const isBrokenBoard = touchedLimitUp && !isLimitUp;
  const isLimitDown = isPriceLimitDown(today.close, today.preClose, limitRatio);
  const isOneWordUp = isLimitUp && today.open >= today.high - 0.005 && today.low >= today.high - 0.005;
  const isOneWordDown = isLimitDown && today.open <= today.low + 0.005 && today.high <= today.low + 0.005;

  const drawdownFromHigh = Math.max(0, highPct - pct);
  const upperShadowPct = Math.max(0, highPct - Math.max(openPct, pct));

  const normPct = pct / limitRatio;
  const normDrawdown = drawdownFromHigh / limitRatio;
  const normUpperShadow = upperShadowPct / limitRatio;

  const is20cm = limitRatio >= 20;

  // 成交额（亿元）
  const rawTodayAmt = Number(today.amt) > 0 ? Number(today.amt) : Number(fallbackAmount) || 0;
  const amountYi = rawTodayAmt > 0 ? rawTodayAmt / 1e8 : 0;

  // 逐日标记涨停/跌停/负反馈
  const limitUpFlags = bars.map((b) => isPriceLimitUp(b.close, b.preClose, limitRatio));
  const limitDownFlags = bars.map((b) => isPriceLimitDown(b.close, b.preClose, limitRatio));
  const brokenFlags = bars.map((b) => isPriceLimitUp(b.high, b.preClose, limitRatio) && !isPriceLimitUp(b.close, b.preClose, limitRatio));
  const bearDayFlags = bars.map((b, i) => {
    const dHighPct = ((b.high - b.preClose) / b.preClose) * 100;
    const dDrawdownNorm = Math.max(0, dHighPct - b.pct) / limitRatio;
    return limitDownFlags[i] || (brokenFlags[i] && dDrawdownNorm >= 0.4) || b.pct / limitRatio <= -0.6;
  });

  // 连续涨停高度
  const streakAt = (idx) => {
    let cnt = 0;
    for (let i = idx; i >= 0; i -= 1) {
      if (limitUpFlags[i]) cnt += 1;
      else break;
    }
    return cnt;
  };
  const todayConsecutiveLimitUps = streakAt(lastIdx);
  const prevConsecutiveLimitUps = lastIdx > 0 ? streakAt(lastIdx - 1) : 0;
  let recentMaxStreak3 = 0;
  for (let i = Math.max(0, lastIdx - 3); i < lastIdx; i += 1) {
    recentMaxStreak3 = Math.max(recentMaxStreak3, streakAt(i));
  }
  let recentMaxStreak5 = 0;
  for (let i = Math.max(0, lastIdx - 5); i < lastIdx; i += 1) {
    recentMaxStreak5 = Math.max(recentMaxStreak5, streakAt(i));
  }

  // 区间累计涨幅
  const gainOver = (endIdx, span) => {
    if (endIdx < 0) return 0;
    const startIdx = Math.max(0, endIdx - span);
    if (startIdx === endIdx) return bars[endIdx].pct;
    // 若窗口覆盖恰好 span 根日线，则用 startIdx 前收盘作基准
    const denom = endIdx - startIdx + 1 <= span ? bars[startIdx].preClose : bars[startIdx].close;
    return denom > 0 ? ((bars[endIdx].close - denom) / denom) * 100 : 0;
  };

  const prevGain5 = prev ? gainOver(lastIdx - 1, 5) : 0;
  const prevGain10 = prev ? gainOver(lastIdx - 1, 10) : 0;
  const gain3 = gainOver(lastIdx, 3);
  const gain5 = gainOver(lastIdx, 5);

  // T-1 距近 20 日最低点涨幅（同时记录近 5 日高点相对近 20 日低点涨幅，避免首个跌停后低估前期高度）
  let prevGainFromLow20 = 0;
  let recentPeakFromLow20 = 0;
  if (prev) {
    const lowWindow = bars.slice(Math.max(0, lastIdx - 20), lastIdx);
    const minLow = Math.min(...lowWindow.map((b) => b.low).filter((v) => v > 0));
    const recentHighWindow = bars.slice(Math.max(0, lastIdx - 5), lastIdx);
    const maxRecentHigh = Math.max(...recentHighWindow.map((b) => b.high).filter((v) => v > 0));
    if (Number.isFinite(minLow) && minLow > 0) {
      prevGainFromLow20 = ((prev.close - minLow) / minLow) * 100;
      if (Number.isFinite(maxRecentHigh) && maxRecentHigh > 0) {
        recentPeakFromLow20 = ((maxRecentHigh - minLow) / minLow) * 100;
      }
    }
  }

  // 5 日量比（今日量 / 之前 5 日均量）
  let volRatio5 = null;
  if (lastIdx >= 1) {
    const prevVols = bars.slice(Math.max(0, lastIdx - 5), lastIdx).map((b) => b.vol).filter((v) => v > 0);
    if (prevVols.length) {
      const avgVol = prevVols.reduce((s, v) => s + v, 0) / prevVols.length;
      if (avgVol > 0) volRatio5 = today.vol / avgVol;
    }
  }

  // 近 3 个交易日 [T-2, T-1, T] 负反馈天数
  let recentBearDays3 = 0;
  for (let i = Math.max(0, lastIdx - 2); i <= lastIdx; i += 1) {
    if (bearDayFlags[i]) recentBearDays3 += 1;
  }

  // 近 [T-3..T-1] 日出现过跌停或重度炸板，且今日继续下跌未修复
  let recentUnrepairedBear = false;
  let lastSevereBearDate = null;
  for (let i = Math.max(0, lastIdx - 3); i < lastIdx; i += 1) {
    const dHighPct = ((bars[i].high - bars[i].preClose) / bars[i].preClose) * 100;
    const dDrawdownNorm = Math.max(0, dHighPct - bars[i].pct) / limitRatio;
    if (limitDownFlags[i] || (brokenFlags[i] && dDrawdownNorm >= 0.5)) {
      if (today.close < bars[i].high * 0.97 && pct < 0) {
        recentUnrepairedBear = true;
        lastSevereBearDate = bars[i].date;
      }
    }
  }

  // 首次封板时间与开板信息
  const seal = parseSealTimeInfo(thsItem, intradayBars, today.preClose, limitRatio);
  const effectiveIsOneWordUp = isOneWordUp || seal.limitUpType === "一字板";

  return {
    code: normCode,
    name: String(name || normCode).trim(),
    date: today.date,
    close: round(today.close, 2),
    preClose: round(today.preClose, 2),
    open: round(today.open, 2),
    high: round(today.high, 2),
    low: round(today.low, 2),
    pct: round(pct, 2),
    openPct: round(openPct, 2),
    highPct: round(highPct, 2),
    lowPct: round(lowPct, 2),
    limitRatio,
    is20cm,
    isLimitUp,
    touchedLimitUp,
    isBrokenBoard,
    isLimitDown,
    isOneWordUp: effectiveIsOneWordUp,
    isOneWordDown,
    drawdownFromHigh: round(drawdownFromHigh, 2),
    upperShadowPct: round(upperShadowPct, 2),
    normPct: round(normPct, 3),
    normDrawdown: round(normDrawdown, 3),
    normUpperShadow: round(normUpperShadow, 3),
    amountYi: round(amountYi, 2),
    todayConsecutiveLimitUps,
    prevConsecutiveLimitUps,
    recentMaxStreak3,
    recentMaxStreak5,
    prevGain5: round(prevGain5, 2),
    prevGain10: round(prevGain10, 2),
    prevGainFromLow20: round(prevGainFromLow20, 2),
    recentPeakFromLow20: round(recentPeakFromLow20, 2),
    gain3: round(gain3, 2),
    gain5: round(gain5, 2),
    volRatio5: round(volRatio5, 2),
    recentBearDays3,
    recentUnrepairedBear,
    lastSevereBearDate,
    sealTimeStr: seal.sealTimeStr,
    sealMinute: seal.sealMinute,
    lastSealTimeStr: seal.lastSealTimeStr,
    openNum: seal.openNum,
    limitUpType: seal.limitUpType || (effectiveIsOneWordUp ? "一字板" : ""),
    highDays: seal.highDays,
    orderAmountYi: seal.orderAmountYi,
    circMvYi: seal.circMvYi,
    turnoverPct: seal.turnoverPct,
    reasonType: seal.reasonType,
    sealSource: seal.source,
    barsCount: bars.length,
  };
}

function amountCapacityScore(amountYi, maxPts = 10) {
  let base = 1;
  if (amountYi >= 15) base = 10;
  else if (amountYi >= 8) base = 8;
  else if (amountYi >= 4) base = 6;
  else if (amountYi >= 1.5) base = 4;
  else if (amountYi >= 0.5) base = 2;
  return maxPts === 10 ? base : Math.max(1, Math.round((base / 10) * maxPts));
}

/**
 * 板块最大空头评分（满分 100 分）
 * 维度：前期涨幅与高度 35 / 当日负反馈形态 40 / 放量出货与持续负反馈 15 / 辨识度与容量 10
 */
export function scoreBearCandidate(m) {
  if (!m) return null;

  const hitLimitDownOrBigDrop = m.isLimitDown || m.normPct <= -0.6;
  const hitBrokenBoard = m.isBrokenBoard && m.normDrawdown >= 0.35;
  const hitLongUpperShadow = m.highPct >= m.limitRatio * 0.5 && (m.normDrawdown >= 0.45 || m.normUpperShadow >= 0.4);
  const hitUnrepairedCarry = m.recentUnrepairedBear && m.pct <= -2.0;

  if (!hitLimitDownOrBigDrop && !hitBrokenBoard && !hitLongUpperShadow && !hitUnrepairedCarry) {
    return null;
  }

  // 维度 1：前期涨幅与高度（35 分）
  const priorStreak = Math.max(m.prevConsecutiveLimitUps || 0, m.recentMaxStreak3 || 0, m.recentMaxStreak5 || 0);
  let streakScore = 0;
  if (priorStreak >= 4) streakScore = 15;
  else if (priorStreak === 3) streakScore = 12;
  else if (priorStreak === 2) streakScore = 9;
  else if (priorStreak === 1) streakScore = 4;

  const priorGain = Math.max(m.prevGain5 || 0, (m.prevGain10 || 0) * 0.75, (m.recentPeakFromLow20 || 0) * 0.85);
  let gainScore = 0;
  if (priorGain >= 40) gainScore = 12;
  else if (priorGain >= 30) gainScore = 10;
  else if (priorGain >= 20) gainScore = 8;
  else if (priorGain >= 12) gainScore = 5;
  else if (priorGain >= 6) gainScore = 3;

  const fromLow20 = Math.max(m.prevGainFromLow20 || 0, (m.recentPeakFromLow20 || 0) * 0.9);
  let posScore = 0;
  if (fromLow20 >= 50) posScore = 8;
  else if (fromLow20 >= 35) posScore = 6;
  else if (fromLow20 >= 20) posScore = 4;
  else if (fromLow20 >= 10) posScore = 2;

  const priorTotal = Math.min(35, streakScore + gainScore + posScore);

  // 维度 2：当日负反馈形态（40 分）
  let patternBase = 6;
  let patternLabel = "负反馈延续";
  if (m.isBrokenBoard && m.normDrawdown >= 0.8 && m.pct <= 0) {
    patternBase = 20;
    patternLabel = "高位炸板翻绿";
  } else if (m.isLimitDown) {
    patternBase = m.is20cm ? 20 : 18;
    patternLabel = m.isOneWordDown ? "一字跌停" : "封死跌停";
  } else if (m.isBrokenBoard && m.normDrawdown >= 0.6) {
    patternBase = 17;
    patternLabel = "炸板大回落长上影";
  } else if (m.isBrokenBoard) {
    patternBase = 14;
    patternLabel = "炸板回落";
  } else if (hitLongUpperShadow && m.normPct <= -0.3) {
    patternBase = 14;
    patternLabel = "冲高回落长上影";
  } else if (hitLimitDownOrBigDrop) {
    patternBase = 12;
    patternLabel = "重挫大阴";
  } else if (hitLongUpperShadow) {
    patternBase = 11;
    patternLabel = "高位长上影";
  } else if (hitUnrepairedCarry) {
    patternBase = m.pct <= -4 ? 9 : 6;
    patternLabel = "跌停后阴跌未修复";
  }

  const severity = Math.max(
    (m.normDrawdown || 0) * 1.05,
    (m.normUpperShadow || 0) * 1.1,
    Math.max(0, -(m.normPct || 0)),
  );
  let severityScore = 0;
  if (severity >= 1.0) severityScore = 20;
  else if (severity >= 0.8) severityScore = 17;
  else if (severity >= 0.65) severityScore = 14;
  else if (severity >= 0.5) severityScore = 11;
  else if (severity >= 0.35) severityScore = 8;
  else severityScore = Math.max(2, Math.round(severity * 20));
  if (m.is20cm && severity >= 0.75) {
    severityScore = Math.min(20, severityScore + 2);
  }
  const patternTotal = Math.min(40, patternBase + severityScore);

  // 维度 3：放量出货与持续负反馈（15 分）
  let volScore = 0;
  if (Number.isFinite(m.volRatio5)) {
    if (m.volRatio5 >= 2.5) volScore = 8;
    else if (m.volRatio5 >= 1.8) volScore = 6;
    else if (m.volRatio5 >= 1.3) volScore = 4;
    else if (m.volRatio5 >= 1.0) volScore = 2;
  }

  let persistScore = 0;
  if (m.recentBearDays3 >= 3) persistScore = 7;
  else if (m.recentBearDays3 === 2) persistScore = 5;
  else if (m.recentBearDays3 === 1 && m.recentUnrepairedBear) persistScore = 4;
  else if (m.recentUnrepairedBear) persistScore = 3;

  const supplyTotal = Math.min(15, volScore + persistScore);

  // 维度 4：板块辨识度与容量（10 分）
  const capacityTotal = amountCapacityScore(m.amountYi || 0, 10);

  const totalScore = Math.min(100, priorTotal + patternTotal + supplyTotal + capacityTotal);
  const tier = totalScore >= 75 ? "核心空头" : totalScore >= 60 ? "显著空头" : "轻度负反馈";

  const tags = [patternLabel];
  if (priorStreak >= 2) tags.push(`${priorStreak}连板高位`);
  if (m.isBrokenBoard || hitLongUpperShadow) {
    tags.push(`回落${m.drawdownFromHigh.toFixed(1)}%`);
  }
  if (m.recentBearDays3 >= 2) {
    tags.push(`近3日${m.recentBearDays3}次负反馈`);
  } else if (m.recentUnrepairedBear && m.lastSevereBearDate) {
    tags.push(`${m.lastSevereBearDate.slice(5)}负反馈未修复`);
  }
  if (Number.isFinite(m.volRatio5) && m.volRatio5 >= 1.5) {
    tags.push(`放量${m.volRatio5.toFixed(1)}x`);
  }

  return {
    code: m.code,
    name: m.name,
    side: "bear",
    totalScore,
    tier,
    patternLabel,
    tags,
    dimensions: {
      prior: { score: priorTotal, max: 35, label: "前期高度" },
      pattern: { score: patternTotal, max: 40, label: "当日杀伤" },
      supply: { score: supplyTotal, max: 15, label: "量能延续" },
      capacity: { score: capacityTotal, max: 10, label: "资金容量" },
    },
    metrics: m,
  };
}

/**
 * 板块最大多头评分（满分 100 分）
 * 维度：当日涨幅与封板强度 35 / 最早上板时间 25 / 近几日涨幅与连板高度 25 / 资金辨识度与领涨地位 15
 */
export function scoreBullCandidate(m, poolRankMeta = null) {
  if (!m) return null;

  const qualified = m.isLimitUp || (m.normPct >= 0.5 && m.normDrawdown <= 0.35);
  if (!qualified) return null;

  // 维度 1：当日涨幅与封板强度（35 分）
  let gainProgress = 0;
  if (m.isLimitUp) {
    gainProgress = m.is20cm ? 22 : 20;
  } else {
    gainProgress = Math.round(Math.min(1, Math.max(0, m.normPct)) * 17);
  }

  let sealQuality = 0;
  if (m.isLimitUp) {
    if (m.isOneWordUp || m.openNum === 0) sealQuality = 13;
    else if (m.openNum === 1) sealQuality = 11;
    else if (m.openNum === 2) sealQuality = 9;
    else if (Number.isFinite(m.openNum) && m.openNum >= 3) sealQuality = 6;
    else sealQuality = 10;
  } else {
    if (m.normDrawdown <= 0.08) sealQuality = 6;
    else if (m.normDrawdown <= 0.18) sealQuality = 4;
    else sealQuality = 2;
  }
  const strengthTotal = Math.min(35, gainProgress + sealQuality);

  // 维度 2：最早上板时间（25 分）
  let sealTimeScore = 0;
  if (m.isLimitUp) {
    if (m.isOneWordUp || (Number.isFinite(m.sealMinute) && m.sealMinute <= 9 * 60 + 35)) {
      sealTimeScore = 25;
    } else if (Number.isFinite(m.sealMinute)) {
      if (m.sealMinute <= 9 * 60 + 45) sealTimeScore = 23;
      else if (m.sealMinute <= 10 * 60) sealTimeScore = 21;
      else if (m.sealMinute <= 10 * 60 + 30) sealTimeScore = 18;
      else if (m.sealMinute <= 11 * 60 + 30) sealTimeScore = 14;
      else if (m.sealMinute <= 13 * 60 + 30) sealTimeScore = 10;
      else if (m.sealMinute <= 14 * 60 + 30) sealTimeScore = 7;
      else sealTimeScore = 4;
    } else {
      sealTimeScore = 12;
    }
  }

  // 维度 3：近几日涨幅与连板高度（25 分）
  let streakScore = 0;
  if (m.todayConsecutiveLimitUps >= 4) streakScore = 13;
  else if (m.todayConsecutiveLimitUps === 3) streakScore = 10;
  else if (m.todayConsecutiveLimitUps === 2) streakScore = 7;
  else if (m.todayConsecutiveLimitUps === 1) streakScore = 3;

  const recentGain = Math.max((m.gain3 || 0) * 1.1, m.gain5 || 0);
  let trendScore = 1;
  if (recentGain >= 45) trendScore = 12;
  else if (recentGain >= 30) trendScore = 10;
  else if (recentGain >= 20) trendScore = 8;
  else if (recentGain >= 12) trendScore = 5;
  else if (recentGain >= 8) trendScore = 3;
  const trendTotal = Math.min(25, streakScore + trendScore);

  // 维度 4：资金辨识度与领涨地位（15 分）
  const capacityScore = amountCapacityScore(m.amountYi || 0, 8);
  let leadScore = 3;
  if (poolRankMeta && Number.isFinite(poolRankMeta.rank)) {
    if (poolRankMeta.rank === 1) leadScore = 7;
    else if (poolRankMeta.rank <= 3) leadScore = 5;
    else if (poolRankMeta.rank <= 5) leadScore = 3;
    else leadScore = 1;
  }
  const recognitionTotal = Math.min(15, capacityScore + leadScore);

  const totalScore = Math.min(100, strengthTotal + sealTimeScore + trendTotal + recognitionTotal);
  const tier = totalScore >= 75 ? "核心多头" : totalScore >= 60 ? "显著多头" : "偏强关注";

  const tags = [];
  if (m.isOneWordUp) {
    tags.push("一字板");
  } else if (m.isLimitUp && m.sealTimeStr) {
    tags.push(`${m.sealTimeStr.slice(0, 5)}上板`);
  } else if (m.isLimitUp) {
    tags.push("涨停");
  } else {
    tags.push(`大涨+${m.pct.toFixed(1)}%`);
  }
  if (m.todayConsecutiveLimitUps >= 2) {
    tags.push(`${m.todayConsecutiveLimitUps}连板`);
  } else if (m.isLimitUp && m.openNum === 0) {
    tags.push("零开板");
  }
  if (m.is20cm) tags.push("20cm");

  return {
    code: m.code,
    name: m.name,
    side: "bull",
    totalScore,
    tier,
    patternLabel: m.isOneWordUp ? "一字涨停" : m.isLimitUp ? "强势涨停" : "趋势大阳",
    tags,
    dimensions: {
      strength: { score: strengthTotal, max: 35, label: "涨幅强度" },
      sealTime: { score: sealTimeScore, max: 25, label: "上板早晚" },
      trend: { score: trendTotal, max: 25, label: "连板趋势" },
      recognition: { score: recognitionTotal, max: 15, label: "领涨辨识" },
    },
    metrics: m,
  };
}

/**
 * 对任意股票池（并集池或单板块池）批量评定最大多头与最大空头。
 */
export function scorePoolBullBear(
  codes,
  metricsByCode,
  codeToMatchedGroups = new Map(),
  { minScore = DEFAULT_MIN_SCORE, maxItems = DEFAULT_MAX_ITEMS } = {},
) {
  const uniqueCodes = [...new Set((codes || []).map((c) => normalizeCode(c)).filter(Boolean))];
  const members = [];
  let limitUpCount = 0;
  let limitDownCount = 0;
  let brokenBoardCount = 0;

  for (const code of uniqueCodes) {
    const m = metricsByCode instanceof Map ? metricsByCode.get(code) : metricsByCode?.[code];
    if (!m) continue;
    members.push(m);
    if (m.isLimitUp) limitUpCount += 1;
    if (m.isLimitDown) limitDownCount += 1;
    if (m.isBrokenBoard) brokenBoardCount += 1;
  }

  // 计算池内多头领涨排名（涨停优先 -> 上板时间越早越靠前 -> 归一化涨幅越高越靠前）
  const bullSortedMembers = members
    .filter((m) => m.isLimitUp || (m.normPct >= 0.5 && m.normDrawdown <= 0.35))
    .sort((a, b) => {
      if (a.isLimitUp !== b.isLimitUp) return a.isLimitUp ? -1 : 1;
      if (a.isLimitUp && b.isLimitUp) {
        const aTime = Number.isFinite(a.sealMinute) ? a.sealMinute : 9999;
        const bTime = Number.isFinite(b.sealMinute) ? b.sealMinute : 9999;
        if (aTime !== bTime) return aTime - bTime;
      }
      return (b.normPct || 0) - (a.normPct || 0) || (b.pct || 0) - (a.pct || 0);
    });
  const rankMap = new Map();
  bullSortedMembers.forEach((m, idx) => rankMap.set(m.code, { rank: idx + 1 }));

  const attachGroups = (entry) => {
    const matched = codeToMatchedGroups.get(entry.code) || [];
    const weightFactor = matched.length
      ? Math.max(...matched.map((g) => (Number.isFinite(g.weight) ? g.weight : SPECULATIVE_GROUP_WEIGHT)))
      : SPECULATIVE_GROUP_WEIGHT;
    const rawScore = entry.totalScore;
    const totalScore = Math.min(100, Math.round(rawScore * weightFactor));
    const tier = entry.side === "bear"
      ? (totalScore >= 75 ? "核心空头" : totalScore >= 60 ? "显著空头" : "轻度负反馈")
      : (totalScore >= 75 ? "核心多头" : totalScore >= 60 ? "显著多头" : "偏强关注");
    const tags = weightFactor < 1
      ? [...(entry.tags || []), `主业×${weightFactor.toFixed(2)}`]
      : [...(entry.tags || [])];

    return {
      ...entry,
      rawScore,
      weightFactor: round(weightFactor, 2),
      totalScore,
      tier,
      tags,
      matchedGroups: matched.map((g) => ({
        key: g.key,
        type: g.type,
        label: g.label,
        weight: Number.isFinite(g.weight) ? g.weight : SPECULATIVE_GROUP_WEIGHT,
      })),
    };
  };

  const allBulls = [];
  const allBears = [];

  for (const m of members) {
    const bull = scoreBullCandidate(m, rankMap.get(m.code) || null);
    if (bull && bull.totalScore >= minScore) {
      allBulls.push(attachGroups(bull));
    }
    const bear = scoreBearCandidate(m);
    if (bear && bear.totalScore >= minScore) {
      allBears.push(attachGroups(bear));
    }
  }

  allBulls.sort(
    (a, b) =>
      b.totalScore - a.totalScore ||
      (b.metrics.isLimitUp ? 1 : 0) - (a.metrics.isLimitUp ? 1 : 0) ||
      (a.metrics.sealMinute ?? 9999) - (b.metrics.sealMinute ?? 9999) ||
      (b.metrics.pct || 0) - (a.metrics.pct || 0),
  );
  allBears.sort(
    (a, b) =>
      b.totalScore - a.totalScore ||
      (b.metrics.drawdownFromHigh || 0) - (a.metrics.drawdownFromHigh || 0) ||
      (a.metrics.pct || 0) - (b.metrics.pct || 0),
  );

  return {
    poolSize: members.length || uniqueCodes.length,
    limitUpCount,
    limitDownCount,
    brokenBoardCount,
    bullCount: allBulls.length,
    coreBullCount: allBulls.filter((b) => b.totalScore >= 75).length,
    bearCount: allBears.length,
    coreBearCount: allBears.filter((b) => b.totalScore >= 75).length,
    bulls: maxItems > 0 ? allBulls.slice(0, maxItems) : allBulls,
    bears: maxItems > 0 ? allBears.slice(0, maxItems) : allBears,
  };
}
