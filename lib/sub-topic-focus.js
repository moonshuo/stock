import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { filterGenericReasonTags } from "./ai-topic-classifier.js";
import { BROAD_GENERIC_CONCEPT_NAMES, isGenericConceptName } from "./concept-registry.js";

export const SUB_CONCEPT_MIN_SIZE = 3;
export const SUB_CONCEPT_MAX_SIZE = 100;
export const EVENT_MIN_STOCKS = 3;
export const EVENT_LOOKBACK_DAYS = 5;
export const RELATIVE_BEAR_MIN_COUNT = 3;
export const RELATIVE_BEAR_RATIO = 0.15;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizeTagKey(text) {
  return String(text || "")
    .trim()
    .replace(/(?:概念|行业|板块|股)$/g, "")
    .replace(/[（）()、，,\s/·\-—]/g, "")
    .toLowerCase();
}

function isDisallowedTag(rawTag) {
  const clean = String(rawTag || "").trim();
  if (!clean || clean.length < 2) return true;
  if (BROAD_GENERIC_CONCEPT_NAMES.has(clean)) return true;
  if (isGenericConceptName(clean)) return true;
  const norm = normalizeTagKey(clean);
  if (!norm || norm.length < 2) return true;
  if (BROAD_GENERIC_CONCEPT_NAMES.has(norm)) return true;
  return false;
}

/**
 * 动态事件热词小池：
 * 严格基于 <= asOfDate 的最近 lookbackDays 个交易日同花顺涨停原因，
 * 同一非泛化催化词累计触发 >= minStocks(3) 只股票涨停且在 asOfDate 当日至少 1 只涨停时建池。
 */
export function extractDynamicEventPools({
  historyStore = { byDate: {} },
  tradingDays = [],
  asOfDate = "",
  conceptRegistry = null,
  minStocks = EVENT_MIN_STOCKS,
  lookbackDays = EVENT_LOOKBACK_DAYS,
} = {}) {
  const out = new Map();
  const cleanAsOf = String(asOfDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanAsOf)) return out;

  const byDate = historyStore?.byDate && typeof historyStore.byDate === "object"
    ? historyStore.byDate
    : {};
  const eligibleDays = [...new Set((tradingDays || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= cleanAsOf))]
    .sort()
    .slice(-Math.max(1, lookbackDays));
  if (!eligibleDays.length) return out;

  const normConceptToCodes = new Map();
  const rawConcepts = conceptRegistry?.concepts && typeof conceptRegistry.concepts === "object"
    ? conceptRegistry.concepts
    : {};
  for (const [cName, entry] of Object.entries(rawConcepts)) {
    if (isDisallowedTag(cName)) continue;
    const hr = Array.isArray(entry?.highRelCodes) ? entry.highRelCodes : [];
    if (!hr.length || hr.length > SUB_CONCEPT_MAX_SIZE) continue;
    const nk = normalizeTagKey(cName);
    if (nk && !normConceptToCodes.has(nk)) {
      normConceptToCodes.set(nk, hr.map(normalizeCode).filter((c) => /^\d{6}$/.test(c)));
    }
  }

  const tagStats = new Map();
  for (const d of eligibleDays) {
    const dayMap = byDate[d];
    if (!dayMap || typeof dayMap !== "object") continue;
    for (const [rawCode, info] of Object.entries(dayMap)) {
      const code = normalizeCode(rawCode);
      if (!/^\d{6}$/.test(code)) continue;
      const reason = String(info?.reason || "").trim();
      if (!reason) continue;
      const tags = filterGenericReasonTags(reason);
      const seenInRow = new Set();
      for (const rawTag of tags) {
        const cleanTag = String(rawTag || "").trim();
        if (isDisallowedTag(cleanTag)) continue;
        const nk = normalizeTagKey(cleanTag);
        if (!nk || seenInRow.has(nk)) continue;
        seenInRow.add(nk);
        let st = tagStats.get(nk);
        if (!st) {
          st = {
            key: nk,
            labelCounts: new Map(),
            triggeredCodes: new Set(),
            yesterdayCodes: new Set(),
          };
          tagStats.set(nk, st);
        }
        st.labelCounts.set(cleanTag, (st.labelCounts.get(cleanTag) || 0) + 1);
        st.triggeredCodes.add(code);
        if (d === cleanAsOf) st.yesterdayCodes.add(code);
      }
    }
  }

  for (const [nk, st] of tagStats.entries()) {
    if (st.triggeredCodes.size < minStocks || st.yesterdayCodes.size < 1) continue;
    const label = [...st.labelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
    const mergedCodes = new Set(st.triggeredCodes);
    const conceptCodes = normConceptToCodes.get(nk);
    if (conceptCodes) {
      for (const c of conceptCodes) mergedCodes.add(c);
    }
    const codes = [...mergedCodes];
    if (codes.length < minStocks || codes.length > SUB_CONCEPT_MAX_SIZE) continue;
    out.set(nk, {
      key: `event:${label}`,
      type: "event",
      label,
      codes,
      triggeredCodes: [...st.triggeredCodes],
      yesterdayTriggeredCount: st.yesterdayCodes.size,
    });
  }

  return out;
}

/**
 * 提取某只股票命中的全部候选 L1 小池：
 * 1) 动态事件热词小池（>= 3 且 <= 100 股）；
 * 2) 细分概念高相关池（highRelCodes，非泛化，3 <= size <= 100）。
 */
export function getCandidateSubPools(rawCode, { conceptRegistry = null, eventPools = null } = {}) {
  const code = normalizeCode(rawCode);
  if (!/^\d{6}$/.test(code)) return [];
  const pools = [];
  const seenKeys = new Set();

  if (eventPools instanceof Map) {
    for (const ev of eventPools.values()) {
      if (!ev || !Array.isArray(ev.codes)) continue;
      if (ev.codes.length < SUB_CONCEPT_MIN_SIZE || ev.codes.length > SUB_CONCEPT_MAX_SIZE) continue;
      if (!ev.codes.includes(code)) continue;
      if (seenKeys.has(ev.key)) continue;
      seenKeys.add(ev.key);
      pools.push(ev);
    }
  }

  const rawConcepts = conceptRegistry?.concepts && typeof conceptRegistry.concepts === "object"
    ? conceptRegistry.concepts
    : {};
  for (const [cName, entry] of Object.entries(rawConcepts)) {
    if (isDisallowedTag(cName)) continue;
    const hr = Array.isArray(entry?.highRelCodes) ? entry.highRelCodes : [];
    if (hr.length < SUB_CONCEPT_MIN_SIZE || hr.length > SUB_CONCEPT_MAX_SIZE) continue;
    const normCodes = hr.map(normalizeCode).filter((c) => /^\d{6}$/.test(c));
    if (!normCodes.includes(code)) continue;
    const uniqueCodes = [...new Set(normCodes)];
    if (uniqueCodes.length < SUB_CONCEPT_MIN_SIZE || uniqueCodes.length > SUB_CONCEPT_MAX_SIZE) continue;
    const key = `sub_concept:${cName}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    pools.push({
      key,
      type: "sub_concept",
      label: cName,
      codes: uniqueCodes,
    });
  }

  return pools;
}

/**
 * 主战场选择器：
 * 在候选 L1 小池中按「昨日涨停密度(0~50) + 今日 9:25 竞价热度(0~50)」竞争，
 * 达到活跃门槛即锁定最高分 L1 小池；否则平滑回退到一级根题材池 basePool。
 */
export function selectFocusedPoolForCandidate({
  code,
  basePool,
  subPools = [],
  watchMetricsByCode = new Map(),
  peerQuotesMap = new Map(),
}) {
  const normCode = normalizeCode(code);
  const getMetric = (c) => (watchMetricsByCode instanceof Map ? watchMetricsByCode.get(c) : watchMetricsByCode?.[c]);
  const getQuote = (c) => (peerQuotesMap instanceof Map ? peerQuotesMap.get(c) : peerQuotesMap?.[c]);

  let best = null;
  for (const sp of subPools || []) {
    if (!sp || !Array.isArray(sp.codes) || sp.codes.length < SUB_CONCEPT_MIN_SIZE) continue;
    const peerCodes = [];
    for (const rawC of sp.codes) {
      const c = normalizeCode(rawC);
      if (!c || c === normCode) continue;
      const m = getMetric(c);
      if (m && isStStockName(m.name)) continue;
      peerCodes.push(c);
    }
    if (peerCodes.length === 0) continue;

    let peerLimitUpCount = 0;
    for (const c of peerCodes) {
      const m = getMetric(c);
      if (m?.isLimitUp) peerLimitUpCount += 1;
    }
    const densityRatio = peerLimitUpCount / peerCodes.length;
    const limitUpScore = clamp(
      Math.min(30, peerLimitUpCount * 10) +
        Math.min(20, densityRatio * 120) +
        (sp.type === "event" && peerLimitUpCount >= 2 ? 5 : 0),
      0,
      50,
    );

    const peerOpens = [];
    let highOpenCount = 0;
    for (const c of peerCodes) {
      const q = getQuote(c);
      const op = q && Number.isFinite(Number(q.openPct)) ? Number(q.openPct) : null;
      if (op === null) continue;
      peerOpens.push(op);
      if (op >= 3.0) highOpenCount += 1;
    }
    const highOpenRatio = peerOpens.length > 0 ? highOpenCount / peerOpens.length : 0;
    const top3 = [...peerOpens].sort((a, b) => b - a).slice(0, 3);
    const top3AvgOpen = top3.length > 0 ? Math.max(0, top3.reduce((s, v) => s + v, 0) / top3.length) : 0;
    const auctionHeatScore = clamp(
      Math.min(22, highOpenCount * 7) +
        Math.min(13, highOpenRatio * 65) +
        Math.min(15, top3AvgOpen * 2.0),
      0,
      50,
    );

    const activated =
      (peerLimitUpCount >= 1 && (peerLimitUpCount >= 2 || densityRatio >= 0.05)) ||
      (highOpenCount >= 2 && top3AvgOpen >= 3.5);
    if (!activated) continue;

    const focusScore = limitUpScore + auctionHeatScore;
    if (
      !best ||
      focusScore > best.focusScore ||
      (focusScore === best.focusScore && sp.type === "event" && best.type !== "event") ||
      (focusScore === best.focusScore && sp.type === best.type && sp.codes.length < best.codes.length)
    ) {
      best = {
        ...sp,
        focusScore: round(focusScore, 1),
        limitUpScore: round(limitUpScore, 1),
        auctionHeatScore: round(auctionHeatScore, 1),
        peerLimitUpCount,
        highOpenCount,
      };
    }
  }

  if (!best) {
    return {
      focused: false,
      mode: "base",
      label: null,
      focusScore: 0,
      limitUpScore: 0,
      auctionHeatScore: 0,
      peerLimitUpCount: 0,
      highOpenCount: 0,
      poolSize: basePool?.codes?.length || 0,
      pool: basePool,
    };
  }

  const groupMeta = {
    key: best.key,
    type: best.type,
    label: best.label,
    weight: 1.0,
    tier: "speculative",
  };
  const codeToMatchedGroups = new Map();
  for (const c of best.codes) {
    codeToMatchedGroups.set(normalizeCode(c), [groupMeta]);
  }
  if (/^\d{6}$/.test(normCode) && !codeToMatchedGroups.has(normCode)) {
    codeToMatchedGroups.set(normCode, [groupMeta]);
  }
  const uniqueCodes = [...new Set([...best.codes.map(normalizeCode), normCode].filter((c) => /^\d{6}$/.test(c)))];

  return {
    focused: true,
    mode: best.type,
    label: best.label,
    focusScore: best.focusScore,
    limitUpScore: best.limitUpScore,
    auctionHeatScore: best.auctionHeatScore,
    peerLimitUpCount: best.peerLimitUpCount,
    highOpenCount: best.highOpenCount,
    poolSize: uniqueCodes.length,
    pool: {
      code: normCode,
      groups: [groupMeta],
      codes: uniqueCodes,
      codeToMatchedGroups,
    },
  };
}

/**
 * 相对空头兜底（当池内无绝对空头时启用）：
 * 综合昨日收盘涨幅最小、冲高回落最大、高开低走及上影线长度，按前 15% 选取最弱后排（至少 minCount=3 只；池内不足 3 只则全取）。
 */
export function selectRelativeBears(
  codes = [],
  watchMetricsByCode = new Map(),
  { excludeCode = "", minCount = RELATIVE_BEAR_MIN_COUNT, ratio = RELATIVE_BEAR_RATIO } = {},
) {
  const normExclude = normalizeCode(excludeCode);
  const getMetric = (c) => (watchMetricsByCode instanceof Map ? watchMetricsByCode.get(c) : watchMetricsByCode?.[c]);
  const ranked = [];

  for (const rawC of new Set((codes || []).map(normalizeCode))) {
    if (!/^\d{6}$/.test(rawC) || rawC === normExclude) continue;
    const m = getMetric(rawC);
    if (!m || isStStockName(m.name)) continue;
    const pct = Number.isFinite(Number(m.pct)) ? Number(m.pct) : 0;
    const openPct = Number.isFinite(Number(m.openPct)) ? Number(m.openPct) : pct;
    const dd = Number.isFinite(Number(m.drawdownFromHigh)) ? Math.max(0, Number(m.drawdownFromHigh)) : 0;
    const upper = Number.isFinite(Number(m.upperShadowPct)) ? Math.max(0, Number(m.upperShadowPct)) : 0;
    const highOpenDrop = Math.max(0, openPct - pct);
    const weakness = -pct + dd * 1.2 + highOpenDrop * 0.8 + upper * 0.5;
    ranked.push({
      code: rawC,
      name: m.name || rawC,
      weakness,
      dd,
      highOpenDrop,
      m,
    });
  }

  ranked.sort((a, b) => b.weakness - a.weakness || (a.m.pct ?? 0) - (b.m.pct ?? 0));
  const safeMin = Math.max(1, Number(minCount) || RELATIVE_BEAR_MIN_COUNT);
  const safeRatio = Math.max(0.05, Math.min(1, Number(ratio) || RELATIVE_BEAR_RATIO));
  const targetCount = Math.min(ranked.length, Math.max(safeMin, Math.ceil(ranked.length * safeRatio)));
  return ranked.slice(0, targetCount).map((item) => ({
    code: item.code,
    name: item.name,
    side: "bear",
    isRelativeBear: true,
    totalScore: Math.round(clamp(45 + item.weakness * 1.5, 40, 58)),
    tier: "相对空头(后排)",
    patternLabel: item.dd >= 3 ? "冲高回落弱势" : item.highOpenDrop >= 2 ? "高开回落滞涨" : "板块后排滞涨",
    metrics: item.m,
  }));
}
