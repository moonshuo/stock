import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";

const ROOT = process.cwd();
export const CONCEPT_REGISTRY_PATH = path.join(ROOT, "data", "concept_constituents.json");

const QQ_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Referer: "https://gu.qq.com/",
};

const CONCEPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EMPTY_REGISTRY = {
  version: 1,
  updatedAt: null,
  concepts: {},
  topicConceptLinks: {},
};

const GENERIC_CONCEPT_RE =
  /^(?:深股通|沪股通|融资融券|富时罗素|标普道琼斯|MSCI|昨日涨停|昨日首板|昨日连板|昨日触板|昨日高振幅|昨日换手|破净股|破发股|专精特新|深圳特区|上海自贸|央企|地方国企|国企改革|央企改革|中字头|ST|含H股|含B股|AB股|转债标的|机构重仓|社保重仓|QFII重仓|基金重仓|高股息|微盘股|小盘股|大盘股|百亿市值|千亿市值|次新股|注册制次新|预增|预盈|业绩预增|高送转|股权转让|回购|增持|定增|并购重组)/i;

function normalizeConceptText(text) {
  return String(text || "")
    .trim()
    .replace(/概念$/g, "")
    .replace(/[（）()、，,\s/·\-—]/g, "")
    .toLowerCase();
}

export function isGenericConceptName(name) {
  const s = String(name || "").trim();
  if (!s || s.length < 2) return true;
  if (GENERIC_CONCEPT_RE.test(s)) return true;
  if (/(?:昨日|今日|本周|百元|低价|高价|破净|摘帽|预增|预减|预亏|重仓|指数成份|300|500|1000|50$)/.test(s)) return true;
  return false;
}

function toQqSymbol(code) {
  const norm = normalizeCode(code);
  return `${norm.startsWith("6") ? "sh" : "sz"}${norm}`;
}

export async function loadConceptRegistry() {
  const raw = await readJsonMemo(CONCEPT_REGISTRY_PATH, EMPTY_REGISTRY);
  return {
    version: 1,
    updatedAt: raw?.updatedAt || null,
    concepts: raw?.concepts && typeof raw.concepts === "object" ? raw.concepts : {},
    topicConceptLinks: raw?.topicConceptLinks && typeof raw.topicConceptLinks === "object" ? raw.topicConceptLinks : {},
  };
}

function saveConceptRegistryAtomic(registry) {
  const next = {
    version: 1,
    updatedAt: new Date().toISOString(),
    concepts: registry.concepts || {},
    topicConceptLinks: registry.topicConceptLinks || {},
  };
  mkdirSync(path.dirname(CONCEPT_REGISTRY_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(CONCEPT_REGISTRY_PATH), ".concept_constituents.writing.json");
  writeFileSync(stagePath, JSON.stringify(next), "utf8");
  renameSync(stagePath, CONCEPT_REGISTRY_PATH);
  invalidateJsonMemo(CONCEPT_REGISTRY_PATH);
  return next;
}

/**
 * 通过腾讯接口抓取单只股票所属的全部有效概念列表（自动过滤泛标签）。
 */
export async function fetchStockQqConcepts(code) {
  const norm = normalizeCode(code);
  if (!/^\d{6}$/.test(norm)) return [];
  const url = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/stockinfo/plate?code=${toQqSymbol(norm)}`;
  const res = await fetch(url, {
    headers: QQ_HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!res?.ok) return [];
  const json = await res.json().catch(() => null);
  const rawList = Array.isArray(json?.data?.concept) ? json.data.concept : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const id = String(item?.id || "").trim();
    const name = String(item?.name || "").trim();
    if (!id || !name || isGenericConceptName(name) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/**
 * 拉取指定腾讯概念 ID 的完整成分股列表（自动分页，上限 600 只）。
 */
export async function fetchQqConceptMembers(conceptId, maxCount = 600) {
  const id = String(conceptId || "").trim();
  if (!id) return [];
  const codes = new Set();
  const pageSize = 200;
  for (let offset = 0; offset < maxCount; offset += pageSize) {
    const url = `https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList?_appver=11.17.0&board_code=pt${encodeURIComponent(id)}&sort_type=priceRatio&direct=down&offset=${offset}&count=${pageSize}`;
    const res = await fetch(url, {
      headers: QQ_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    if (!res?.ok) break;
    const json = await res.json().catch(() => null);
    const list = Array.isArray(json?.data?.rank_list) ? json.data.rank_list : [];
    const total = Number(json?.data?.total || 0);
    for (const row of list) {
      const code = normalizeCode(String(row?.code || "").replace(/^[a-z]{2}/i, ""));
      if (/^\d{6}$/.test(code)) codes.add(code);
    }
    if (list.length < pageSize || (total > 0 && offset + list.length >= total)) break;
  }
  return [...codes].sort();
}

export function matchConceptEntry(targetName, conceptCandidates = []) {
  const targetNorm = normalizeConceptText(targetName);
  if (!targetNorm || !Array.isArray(conceptCandidates) || !conceptCandidates.length) return null;

  const exact = conceptCandidates.find((c) => normalizeConceptText(c.name) === targetNorm);
  if (exact) return exact;

  // 优先较短的包含匹配（例如「可控核聚变」匹配「可控核聚变」，「电池」匹配「锂电池概念」）
  const included = conceptCandidates
    .filter((c) => {
      const cn = normalizeConceptText(c.name);
      return cn.length >= 2 && (cn.includes(targetNorm) || targetNorm.includes(cn));
    })
    .sort((a, b) => Math.abs(normalizeConceptText(a.name).length - targetNorm.length) - Math.abs(normalizeConceptText(b.name).length - targetNorm.length));
  return included[0] || null;
}

/**
 * 确保指定概念的全量成分股已缓存至 data/concept_constituents.json，并绑定到自定义根题材。
 */
export async function ensureConceptConstituents({
  conceptName,
  sampleCode,
  rootTopicTitle,
  stockConcepts = null,
  registryState = null,
}) {
  const cleanRoot = String(rootTopicTitle || "").trim();
  const cleanTarget = String(conceptName || cleanRoot || "").trim();
  if (!cleanTarget) return { ok: false, reason: "概念名为空" };

  const ownedRegistry = !registryState;
  const registry = registryState || await loadConceptRegistry();
  const now = Date.now();

  let matchedName = null;
  let existing = registry.concepts[cleanTarget];
  if (existing && Array.isArray(existing.codes) && existing.codes.length > 0) {
    matchedName = cleanTarget;
  } else {
    const targetNorm = normalizeConceptText(cleanTarget);
    for (const [k, entry] of Object.entries(registry.concepts)) {
      if (normalizeConceptText(k) === targetNorm && Array.isArray(entry?.codes) && entry.codes.length > 0) {
        existing = entry;
        matchedName = k;
        break;
      }
    }
  }

  let updated = false;
  let membersCount = 0;

  if (existing && existing.updatedAt && now - Date.parse(existing.updatedAt) < CONCEPT_TTL_MS && existing.codes.length > 0) {
    membersCount = existing.codes.length;
  } else if (sampleCode) {
    const candidates = Array.isArray(stockConcepts) && stockConcepts.length
      ? stockConcepts
      : await fetchStockQqConcepts(sampleCode);
    const matched = matchConceptEntry(cleanTarget, candidates) || (cleanRoot && cleanRoot !== cleanTarget ? matchConceptEntry(cleanRoot, candidates) : null);
    if (matched) {
      const codes = await fetchQqConceptMembers(matched.id);
      if (codes.length > 0) {
        matchedName = matched.name;
        registry.concepts[matched.name] = {
          id: matched.id,
          name: matched.name,
          updatedAt: new Date().toISOString(),
          codes,
        };
        membersCount = codes.length;
        updated = true;
      }
    }
  }

  if (cleanRoot && matchedName) {
    const prevLinks = Array.isArray(registry.topicConceptLinks[cleanRoot])
      ? registry.topicConceptLinks[cleanRoot]
      : [];
    if (!prevLinks.includes(matchedName)) {
      registry.topicConceptLinks[cleanRoot] = [...prevLinks, matchedName];
      updated = true;
    }
  }

  if (updated && ownedRegistry) {
    saveConceptRegistryAtomic(registry);
  }

  return {
    ok: Boolean(matchedName),
    conceptName: matchedName,
    membersCount,
    updated,
  };
}

export function persistConceptRegistry(registry) {
  return saveConceptRegistryAtomic(registry);
}
