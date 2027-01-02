import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { isStStockName, normalizeCode } from "../app/lib/sectorSystem.js";
import { filterGenericReasonTags } from "./ai-topic-classifier.js";
import { BROAD_GENERIC_CONCEPT_NAMES, isGenericConceptName } from "./concept-registry.js";

export const MARKET_ACTIVE_THEMES_PATH = path.join(process.cwd(), "data", "market_active_themes.json");
export const MORNING_BURST_MIN_OPEN_PCT = 5.0;
export const MORNING_BURST_LEADER_PCT = 7.0;
export const MORNING_BURST_MIN_PIONEERS = 3;
export const THEME_SUB_CONCEPT_MIN = 3;
export const THEME_SUB_CONCEPT_MAX = 100;

export const DISALLOWED_THEME_CONCEPTS = new Set([
  ...BROAD_GENERIC_CONCEPT_NAMES,
  "云计算",
  "大数据",
  "国产软件",
  "互联网金融",
  "软件开发",
  "计算机应用",
  "电子元件",
]);

function normalizeKey(text) {
  return String(text || "")
    .trim()
    .replace(/(?:概念|行业|板块|股)$/g, "")
    .replace(/[（）()、，,\s/·\-—]/g, "")
    .toLowerCase();
}

const DISALLOWED_NORM = new Set([...DISALLOWED_THEME_CONCEPTS].map(normalizeKey));

export function isDisallowedThemeName(rawName) {
  const clean = String(rawName || "").trim();
  if (!clean || clean.length < 2) return true;
  if (DISALLOWED_THEME_CONCEPTS.has(clean)) return true;
  if (isGenericConceptName(clean)) return true;
  const nk = normalizeKey(clean);
  if (!nk || nk.length < 2 || DISALLOWED_NORM.has(nk)) return true;
  return false;
}

function getAiConfig() {
  const apiKey = String(process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY || "").trim();
  const baseUrl = String(process.env.AI_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
  const model = String(process.env.AI_MODEL || "deepseek-chat").trim();
  return { configured: Boolean(apiKey), apiKey, baseUrl, model };
}

export async function loadMarketActiveThemes() {
  const raw = await readJsonMemo(MARKET_ACTIVE_THEMES_PATH, { version: 1, byDate: {} });
  return {
    version: 1,
    byDate: raw?.byDate && typeof raw.byDate === "object" ? structuredClone(raw.byDate) : {},
  };
}

export function saveMarketActiveThemesAtomic(store) {
  mkdirSync(path.dirname(MARKET_ACTIVE_THEMES_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(MARKET_ACTIVE_THEMES_PATH), ".market_active_themes.writing.json");
  writeFileSync(
    stagePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), byDate: store.byDate || {} }),
    "utf8",
  );
  renameSync(stagePath, MARKET_ACTIVE_THEMES_PATH);
  invalidateJsonMemo(MARKET_ACTIVE_THEMES_PATH);
}

function buildNormConceptMap(conceptRegistry) {
  const normMap = new Map();
  const rawConcepts = conceptRegistry?.concepts && typeof conceptRegistry.concepts === "object"
    ? conceptRegistry.concepts
    : {};
  for (const [cName, entry] of Object.entries(rawConcepts)) {
    if (isDisallowedThemeName(cName)) continue;
    const hr = Array.isArray(entry?.highRelCodes) ? entry.highRelCodes : [];
    if (hr.length < THEME_SUB_CONCEPT_MIN || hr.length > THEME_SUB_CONCEPT_MAX) continue;
    const nk = normalizeKey(cName);
    if (nk && !normMap.has(nk)) {
      normMap.set(nk, {
        name: cName,
        codes: [...new Set(hr.map(normalizeCode).filter((c) => /^\d{6}$/.test(c)))],
      });
    }
  }
  return normMap;
}

/**
 * 本地确定性规则回退：仅读 <= asOfDate 近 3 个交易日全市场涨停原因，
 * 剔除泛标签与 < 3 只独苗，输出 2~5 条真实活跃主线/支线。
 */
export function induceDailyActiveThemesByRule({
  historyStore = { byDate: {} },
  tradingDays = [],
  asOfDate = "",
  conceptRegistry = null,
  lookbackDays = 3,
  minStocks = 3,
  maxThemes = 5,
} = {}) {
  const cleanAsOf = String(asOfDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanAsOf)) return [];
  const byDate = historyStore?.byDate && typeof historyStore.byDate === "object" ? historyStore.byDate : {};
  const days = [...new Set((tradingDays || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= cleanAsOf))]
    .sort()
    .slice(-Math.max(1, lookbackDays));
  if (!days.length) return [];

  const normConceptMap = buildNormConceptMap(conceptRegistry);
  const tagMap = new Map();

  for (const d of days) {
    const dayObj = byDate[d];
    if (!dayObj || typeof dayObj !== "object") continue;
    for (const [rawCode, info] of Object.entries(dayObj)) {
      const code = normalizeCode(rawCode);
      if (!/^\d{6}$/.test(code)) continue;
      const reason = String(info?.reason || "").trim();
      if (!reason) continue;
      const tags = filterGenericReasonTags(reason);
      const seenRow = new Set();
      for (const rawTag of tags) {
        const cleanTag = String(rawTag || "").trim();
        if (isDisallowedThemeName(cleanTag)) continue;
        const nk = normalizeKey(cleanTag);
        if (!nk || seenRow.has(nk)) continue;
        seenRow.add(nk);
        let st = tagMap.get(nk);
        if (!st) {
          st = {
            nk,
            labelCounts: new Map(),
            triggeredSet: new Set(),
            yesterdaySet: new Set(),
          };
          tagMap.set(nk, st);
        }
        st.labelCounts.set(cleanTag, (st.labelCounts.get(cleanTag) || 0) + 1);
        st.triggeredSet.add(code);
        if (d === cleanAsOf) st.yesterdaySet.add(code);
      }
    }
  }

  const ranked = [];
  for (const st of tagMap.values()) {
    if (st.triggeredSet.size < minStocks || st.yesterdaySet.size < 1) continue;
    const label = [...st.labelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
    const matchedConcept = normConceptMap.get(st.nk) || null;
    const yCount = st.yesterdaySet.size;
    const tCount = st.triggeredSet.size;
    const tier = yCount >= 5 || tCount >= 6 ? "mainline" : "branch";
    ranked.push({
      score: yCount * 10 + tCount * 3,
      theme: {
        id: `rule:${cleanAsOf}:${st.nk}`,
        name: label,
        tier,
        source: "rule",
        triggeredCodes: [...st.triggeredSet],
        yesterdayCodes: [...st.yesterdaySet],
        conceptNames: matchedConcept ? [matchedConcept.name] : [],
        summary: `近3日 ${tCount} 只涨停（昨日 ${yCount} 只）`,
      },
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, maxThemes).map((x) => x.theme);
}

function validateAiThemes(rawThemes, { validRecentCodes, validYesterdayCodes, allowedConceptNames, asOfDate }) {
  if (!Array.isArray(rawThemes)) return [];
  const validConcepts = new Set(allowedConceptNames);
  const out = [];
  const seenNames = new Set();
  for (const item of rawThemes) {
    const name = String(item?.name || "").trim();
    if (!name || isDisallowedThemeName(name)) continue;
    const nk = normalizeKey(name);
    if (!nk || seenNames.has(nk)) continue;
    const triggeredCodes = [...new Set(
      (Array.isArray(item?.triggeredCodes) ? item.triggeredCodes : [])
        .map(normalizeCode)
        .filter((c) => validRecentCodes.has(c)),
    )];
    const yesterdayCodes = [...new Set(
      (Array.isArray(item?.yesterdayCodes) ? item.yesterdayCodes : [])
        .map(normalizeCode)
        .filter((c) => validYesterdayCodes.has(c)),
    )];
    // 确保 triggeredCodes 至少包含 yesterdayCodes
    for (const yc of yesterdayCodes) {
      if (!triggeredCodes.includes(yc)) triggeredCodes.push(yc);
    }
    if (triggeredCodes.length < 3 || yesterdayCodes.length < 1) continue;
    const conceptNames = [...new Set(
      (Array.isArray(item?.conceptHints) ? item.conceptHints : [])
        .map((s) => String(s || "").trim())
        .filter((s) => s && validConcepts.has(s) && !isDisallowedThemeName(s)),
    )].slice(0, 2);
    const tier = item?.tier === "mainline" || yesterdayCodes.length >= 5 || triggeredCodes.length >= 6
      ? "mainline"
      : "branch";
    seenNames.add(nk);
    out.push({
      id: `ai:${asOfDate}:${nk}`,
      name,
      tier,
      source: "deepseek",
      triggeredCodes,
      yesterdayCodes,
      conceptNames,
      summary: String(item?.summary || `近3日 ${triggeredCodes.length} 只涨停（昨日 ${yesterdayCodes.length} 只）`).trim().slice(0, 60),
    });
    if (out.length >= 5) break;
  }
  return out;
}

async function callDeepSeekDailyThemes({ asOfDate, recentRows, yesterdayRows, allowedConceptNames }) {
  const ai = getAiConfig();
  if (!ai.configured || !yesterdayRows.length) return null;

  const systemPrompt = [
    "你是 A 股短线游资复盘分析师，任务是从近 3 个交易日全市场涨停股及真实涨停原因中，自上而下归纳出当天真正正在炒作的 2~5 条活跃主线/细分催化。",
    "严格要求：",
    "1. 颗粒度必须细到真实炒作点（例如输出「光刻胶」而非「化工」，输出「网络安全」而非「计算机软件」，输出「DeepSeek拟IPO」而非「算力」）。",
    "2. 禁止输出国企改革、业绩预增、华为概念、云计算、大数据、国产软件、人工智能、数字经济、智慧城市等超宽泛大筐。",
    "3. 每条主线 triggeredCodes 必须来自输入清单且 >= 3 只；yesterdayCodes 必须来自昨日涨停清单且 >= 1 只；零散独苗不要硬凑。",
    "4. conceptHints 只能从给定的 allowedConceptNames 列表中选择 0~2 个最精准的细分概念名，宁缺毋滥。",
    "5. 仅输出合法 JSON：{\"themes\":[{\"name\":\"...\",\"tier\":\"mainline|branch\",\"triggeredCodes\":[\"000001\"],\"yesterdayCodes\":[\"000001\"],\"conceptHints\":[\"...\"],\"summary\":\"不超过25字\"}]}",
  ].join("\n");

  const userPayload = {
    asOfDate,
    yesterdayLimitUps: yesterdayRows.slice(0, 120),
    earlier2DaysLimitUps: recentRows.filter((r) => r.date !== asOfDate).slice(0, 120),
    allowedConceptNames: allowedConceptNames.slice(0, 180),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    const res = await fetch(`${ai.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify({
        model: ai.model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: JSON.stringify(userPayload) },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content);
    return Array.isArray(parsed?.themes) ? parsed.themes : [];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }));
  return results;
}

/**
 * 批量获取/补齐指定日期的全市场活跃主线（每日仅 1 次 DeepSeek 归纳，永久按日期缓存至 data/market_active_themes.json）。
 */
export async function ensureMarketActiveThemesForDates(
  dates = [],
  { historyStore = { byDate: {} }, tradingDays = [], conceptRegistry = null, maxFetch = 60 } = {},
) {
  const store = await loadMarketActiveThemes();
  const sortedDays = [...new Set((tradingDays || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  const normConceptMap = buildNormConceptMap(conceptRegistry);
  const allowedConceptNames = [...normConceptMap.values()].map((x) => x.name);
  const aiConfigured = getAiConfig().configured;
  const resultByDate = new Map();

  const cleanDates = [...new Set((dates || []).map((d) => String(d || "").trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))];
  const missingDates = [];

  for (const d of cleanDates) {
    const cached = store.byDate?.[d];
    if (cached && Array.isArray(cached.themes)) {
      resultByDate.set(d, cached.themes);
    } else {
      missingDates.push(d);
    }
  }

  const toFetch = missingDates.slice(0, maxFetch);
  let dirty = false;

  await runWithConcurrency(toFetch, 3, async (d) => {
    const days3 = sortedDays.filter((x) => x <= d).slice(-3);
    const recentRows = [];
    const yesterdayRows = [];
    const validRecentCodes = new Set();
    const validYesterdayCodes = new Set();
    for (const dayStr of days3) {
      const dayObj = historyStore?.byDate?.[dayStr];
      if (!dayObj || typeof dayObj !== "object") continue;
      for (const [rawCode, info] of Object.entries(dayObj)) {
        const code = normalizeCode(rawCode);
        const reason = String(info?.reason || "").trim();
        if (!/^\d{6}$/.test(code) || !reason) continue;
        const name = String(info?.name || code).trim();
        const row = { date: dayStr, code, name, reason };
        recentRows.push(row);
        validRecentCodes.add(code);
        if (dayStr === d) {
          yesterdayRows.push(row);
          validYesterdayCodes.add(code);
        }
      }
    }

    if (!yesterdayRows.length) {
      resultByDate.set(d, []);
      return;
    }

    let finalThemes = null;
    let source = "rule";
    if (aiConfigured) {
      const aiRaw = await callDeepSeekDailyThemes({
        asOfDate: d,
        recentRows,
        yesterdayRows,
        allowedConceptNames,
      });
      if (aiRaw) {
        const validated = validateAiThemes(aiRaw, {
          validRecentCodes,
          validYesterdayCodes,
          allowedConceptNames,
          asOfDate: d,
        });
        if (validated.length > 0 || aiRaw.length === 0) {
          finalThemes = validated;
          source = "deepseek";
        }
      }
    }

    if (finalThemes === null) {
      finalThemes = induceDailyActiveThemesByRule({
        historyStore,
        tradingDays: sortedDays,
        asOfDate: d,
        conceptRegistry,
      });
      source = "rule";
    }

    resultByDate.set(d, finalThemes);
    // 仅在 DeepSeek 成功返回或未配置密钥时持久化，避免临时网络故障固化降级结果
    if (source === "deepseek" || !aiConfigured) {
      store.byDate[d] = {
        date: d,
        source,
        updatedAt: new Date().toISOString(),
        themes: finalThemes,
      };
      dirty = true;
    }
  });

  if (dirty) {
    saveMarketActiveThemesAtomic(store);
  }
  return resultByDate;
}

/**
 * T 日 9:25 早盘突发新主线识别：
 * 扫描全市场非 ST、昨日非一字涨停、今日 openPct >= 5.0%（或一字涨停）的早盘先锋；
 * 同一非泛化细分概念（3~100 股）聚集 >= 3 只先锋且至少 1 只 >= 7.0%/一字 -> 当场触发突发主线。
 */
export function detectMorningBurstThemes({
  peerQuotesMap = new Map(),
  watchMetricsByCode = null,
  conceptRegistry = null,
  nameMap = null,
  minOpenPct = MORNING_BURST_MIN_OPEN_PCT,
  leaderPct = MORNING_BURST_LEADER_PCT,
  minPioneers = MORNING_BURST_MIN_PIONEERS,
  maxBursts = 2,
} = {}) {
  const getQuote = (c) => (peerQuotesMap instanceof Map ? peerQuotesMap.get(c) : peerQuotesMap?.[c]);
  const getMetric = (c) => (watchMetricsByCode instanceof Map ? watchMetricsByCode.get(c) : watchMetricsByCode?.[c]);
  const getName = (c) => {
    const m = getMetric(c);
    if (m?.name) return m.name;
    if (nameMap instanceof Map && nameMap.get(c)) return nameMap.get(c);
    if (nameMap && typeof nameMap === "object" && nameMap[c]) return nameMap[c];
    return c;
  };

  const pioneersByCode = new Map();
  const entries = peerQuotesMap instanceof Map ? peerQuotesMap.entries() : Object.entries(peerQuotesMap || {});
  for (const [rawCode, q] of entries) {
    const code = normalizeCode(rawCode);
    if (!/^\d{6}$/.test(code) || !q) continue;
    if (isStStockName(getName(code))) continue;
    const prevM = getMetric(code);
    if (prevM?.isOneWordUp) continue;
    const op = Number.isFinite(Number(q.openPct)) ? Number(q.openPct) : null;
    const isOneWord = Boolean(q.isOneWordUp);
    if (!isOneWord && (op === null || op < minOpenPct)) continue;
    pioneersByCode.set(code, { code, openPct: op ?? 10, isOneWordUp: isOneWord });
  }

  if (pioneersByCode.size < minPioneers) return [];

  const rawConcepts = conceptRegistry?.concepts && typeof conceptRegistry.concepts === "object"
    ? conceptRegistry.concepts
    : {};
  const bursts = [];

  for (const [cName, entry] of Object.entries(rawConcepts)) {
    if (isDisallowedThemeName(cName)) continue;
    const hr = Array.isArray(entry?.highRelCodes) ? entry.highRelCodes : [];
    if (hr.length < THEME_SUB_CONCEPT_MIN || hr.length > THEME_SUB_CONCEPT_MAX) continue;
    const normCodes = [...new Set(hr.map(normalizeCode).filter((c) => /^\d{6}$/.test(c)))];
    const hitPioneers = [];
    for (const c of normCodes) {
      const p = pioneersByCode.get(c);
      if (p) hitPioneers.push(p);
    }
    if (hitPioneers.length < minPioneers) continue;
    const hasLeader = hitPioneers.some((p) => p.isOneWordUp || p.openPct >= leaderPct);
    if (!hasLeader) continue;

    hitPioneers.sort((a, b) => b.openPct - a.openPct);
    const avgOpen = hitPioneers.reduce((s, p) => s + p.openPct, 0) / hitPioneers.length;
    bursts.push({
      score: hitPioneers.length * 15 + avgOpen,
      theme: {
        id: `burst:${cName}`,
        name: cName,
        tier: "burst",
        source: "morning_burst",
        pioneerCodes: hitPioneers.map((p) => p.code),
        triggeredCodes: hitPioneers.map((p) => p.code),
        yesterdayCodes: [],
        conceptNames: [cName],
        memberCodes: [...new Set([...hitPioneers.map((p) => p.code), ...normCodes])],
        summary: `早盘突发抢筹（${hitPioneers.length}只≥+${minOpenPct}%先锋，均开+${avgOpen.toFixed(1)}%）`,
      },
    });
  }

  bursts.sort((a, b) => b.score - a.score);
  return bursts.slice(0, maxBursts).map((x) => x.theme);
}

/**
 * 合并 T-1 活跃主线与 T 日早盘突发主线，并展开每条主线的完整 memberCodes。
 */
export function buildDailyActiveThemePools({ dailyThemes = [], morningBursts = [], conceptRegistry = null } = {}) {
  const rawConcepts = conceptRegistry?.concepts && typeof conceptRegistry.concepts === "object"
    ? conceptRegistry.concepts
    : {};
  const merged = [];
  const seenKeys = new Set();

  for (const raw of [...(morningBursts || []), ...(dailyThemes || [])]) {
    if (!raw || !raw.name) continue;
    const nk = normalizeKey(raw.name);
    if (!nk) continue;
    const uniqueKey = `${raw.tier === "burst" ? "burst" : "t1"}:${nk}`;
    if (seenKeys.has(uniqueKey)) continue;
    seenKeys.add(uniqueKey);

    const members = new Set([
      ...(raw.triggeredCodes || []),
      ...(raw.yesterdayCodes || []),
      ...(raw.pioneerCodes || []),
      ...(raw.memberCodes || []),
    ].map(normalizeCode).filter((c) => /^\d{6}$/.test(c)));

    for (const cName of raw.conceptNames || []) {
      if (isDisallowedThemeName(cName)) continue;
      const hr = Array.isArray(rawConcepts[cName]?.highRelCodes) ? rawConcepts[cName].highRelCodes : [];
      if (hr.length >= THEME_SUB_CONCEPT_MIN && hr.length <= THEME_SUB_CONCEPT_MAX) {
        for (const c of hr) {
          const nc = normalizeCode(c);
          if (/^\d{6}$/.test(nc)) members.add(nc);
        }
      }
    }

    const memberCodes = [...members];
    if (!memberCodes.length) continue;

    merged.push({
      id: raw.id || uniqueKey,
      name: raw.name,
      tier: raw.tier === "burst" ? "burst" : (raw.tier === "mainline" ? "mainline" : "branch"),
      source: raw.source || "rule",
      triggeredCodes: [...new Set((raw.triggeredCodes || []).map(normalizeCode))],
      yesterdayCodes: [...new Set((raw.yesterdayCodes || []).map(normalizeCode))],
      pioneerCodes: [...new Set((raw.pioneerCodes || []).map(normalizeCode))],
      conceptNames: raw.conceptNames || [],
      memberCodes,
      summary: raw.summary || "",
    });
  }
  return merged;
}

/**
 * 自上而下对号入座：只从今日活跃主线中匹配，绝不乱翻静态大概念。
 * 优先级：1) 早盘突发主线 -> 2) 昨日/近3日直接触发主线 -> 3) 主线精准成员池 -> 4) 非主线独立股（选项 A）
 */
export function matchCandidateToActiveTheme(rawCode, activeThemes = [], basePool = null) {
  const code = normalizeCode(rawCode);
  const themes = Array.isArray(activeThemes) ? activeThemes : [];

  const rankT1 = (a, b) => {
    const ta = a.tier === "mainline" ? 1 : 0;
    const tb = b.tier === "mainline" ? 1 : 0;
    if (tb !== ta) return tb - ta;
    return (b.yesterdayCodes?.length || 0) - (a.yesterdayCodes?.length || 0) ||
      (b.triggeredCodes?.length || 0) - (a.triggeredCodes?.length || 0);
  };

  let picked = null;
  let matchReason = null;

  const burstHit = themes.find((t) => t.tier === "burst" && t.memberCodes.includes(code));
  if (burstHit) {
    picked = burstHit;
    matchReason = "morning_burst";
  } else {
    const directHits = themes
      .filter((t) => t.tier !== "burst" && (t.yesterdayCodes.includes(code) || t.triggeredCodes.includes(code)))
      .sort(rankT1);
    if (directHits.length > 0) {
      picked = directHits[0];
      matchReason = "direct_trigger";
    } else {
      const memberHits = themes
        .filter((t) => t.tier !== "burst" && t.memberCodes.includes(code))
        .sort(rankT1);
      if (memberHits.length > 0) {
        picked = memberHits[0];
        matchReason = "concept_member";
      }
    }
  }

  if (!picked) {
    return {
      matched: false,
      isNonMainline: true,
      matchReason: "none",
      theme: null,
      pool: basePool,
    };
  }

  const groupMeta = {
    key: `theme:${picked.name}`,
    type: picked.tier === "burst" ? "burst" : "active_theme",
    label: picked.name,
    weight: 1.0,
    tier: "speculative",
  };
  const uniqueCodes = [...new Set([...picked.memberCodes, code].filter((c) => /^\d{6}$/.test(c)))];
  const codeToMatchedGroups = new Map();
  for (const c of uniqueCodes) {
    codeToMatchedGroups.set(c, [groupMeta]);
  }

  return {
    matched: true,
    isNonMainline: false,
    matchReason,
    theme: picked,
    pool: {
      code,
      groups: [groupMeta],
      codes: uniqueCodes,
      codeToMatchedGroups,
    },
  };
}
