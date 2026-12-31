import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";

const ROOT = process.cwd();
export const CONCEPT_REGISTRY_PATH = path.join(ROOT, "data", "concept_constituents.json");
export const BACKTEST_CONCEPT_POOL_PATH = path.join(ROOT, "data", "backtest_concept_pool.json");
const STOCK_SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");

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
  linkFirstSeen: {},
};

const GENERIC_CONCEPT_RE =
  /^(?:深股通|沪股通|融资融券|富时罗素|标普道琼斯|MSCI|昨日涨停|昨日首板|昨日连板|昨日触板|昨日高振幅|昨日换手|破净股|破发股|专精特新|深圳特区|上海自贸|央企|地方国企|国企改革|央企改革|中字头|ST|含H股|含B股|AB股|转债标的|机构重仓|社保重仓|QFII重仓|基金重仓|高股息|微盘股|小盘股|大盘股|百亿市值|千亿市值|次新股|注册制次新|预增|预盈|业绩预增|高送转|股权转让|回购|增持|定增|并购重组)/i;

// 大筐概念快速预筛关键词（先剔除明显无关的擦边/历史僵尸股）
const DOMAIN_PRESCREEN_KEYWORDS = [
  { match: /电池|锂电|固态|钠电|盐湖提锂|碳酸锂|储能/, re: /锂|电池|正极|负极|隔膜|电解液|磷酸铁|三元|铝箔|钠离子|固态|储能电芯|电解质|六氟磷酸|VC|EC溶剂|电池回收|电池材料|储能系统/ },
  { match: /可控核聚变|核聚变/, re: /核聚变|核电|超导|托卡马克|磁体|真空室|核能|辐射|核工程|特种合金|换热|阀门/ },
  { match: /机器人|减速器|丝杠|具身/, re: /机器人|减速器|丝杠|谐波|伺服|电机|传感器|灵巧手|执行器|轴承|传动|自动化|工控|机床|磨床/ },
  { match: /量子/, re: /量子|密码|加密|安全|通信|网络安全|信息安全|政务安全/ },
  { match: /网络安全|数据安全|信创/, re: /网络安全|信息安全|数据安全|密码|信创|防火墙|终端安全|操作系统|数据库|国产软件/ },
  { match: /光刻机|光刻胶|半导体|芯片/, re: /光刻|半导体|晶圆|芯片|集成电路|封装|测试|刻蚀|薄膜沉积|硅片|材料|电子特气/ },
  { match: /算力|CPO|光通信|光纤|数据中心|液冷/, re: /算力|服务器|数据中心|交换机|光模块|光通信|光纤|液冷|IDC|AIDC|GPU|CPU|铜缆/ },
  { match: /商业航天|卫星/, re: /航天|卫星|火箭|雷达|通信|星链|宇航|军工电子|测控|航空/ },
  { match: /光伏/, re: /光伏|硅料|硅片|组件|逆变器|电池片|胶膜|支架|玻璃|HJT|TOPCon|钙钛矿/ },
  { match: /风电/, re: /风电|风机|叶片|塔筒|海缆|轴承|齿轮箱|铸件|变流器/ },
  { match: /创新药|中药|医药/, re: /创新药|原料药|制剂|生物药|ADC|GLP|CXO|中药|疫苗|医疗|医药|诊断/ },
  { match: /短剧|影视|游戏|文化传媒/, re: /影视|院线|电影|剧|游戏|传媒|出版|广告|营销|IP|动漫|文化/ },
  { match: /稀土|永磁/, re: /稀土|永磁|钕铁硼|磁材/ },
];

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

function getAiConfig() {
  const apiKey = String(process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY || "").trim();
  const baseUrl = String(process.env.AI_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
  const model = String(process.env.AI_MODEL || "deepseek-chat").trim();
  return { configured: Boolean(apiKey), apiKey, baseUrl, model };
}

function getTodayCstDateStr() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export async function loadConceptRegistry(filePath = CONCEPT_REGISTRY_PATH) {
  const raw = await readJsonMemo(filePath, EMPTY_REGISTRY);
  return {
    version: 1,
    updatedAt: raw?.updatedAt || null,
    concepts: raw?.concepts && typeof raw.concepts === "object" ? raw.concepts : {},
    topicConceptLinks: raw?.topicConceptLinks && typeof raw.topicConceptLinks === "object" ? raw.topicConceptLinks : {},
    linkFirstSeen: raw?.linkFirstSeen && typeof raw.linkFirstSeen === "object" ? raw.linkFirstSeen : {},
  };
}

function saveConceptRegistryAtomic(registry, filePath = CONCEPT_REGISTRY_PATH) {
  const next = {
    version: 1,
    updatedAt: new Date().toISOString(),
    concepts: registry.concepts || {},
    topicConceptLinks: registry.topicConceptLinks || {},
    linkFirstSeen: registry.linkFirstSeen || {},
  };
  mkdirSync(path.dirname(filePath), { recursive: true });
  const stagePath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.writing.json`);
  writeFileSync(stagePath, JSON.stringify(next), "utf8");
  renameSync(stagePath, filePath);
  invalidateJsonMemo(filePath);
  return next;
}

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

  const included = conceptCandidates
    .filter((c) => {
      const cn = normalizeConceptText(c.name);
      return cn.length >= 2 && (cn.includes(targetNorm) || targetNorm.includes(cn));
    })
    .sort((a, b) => Math.abs(normalizeConceptText(a.name).length - targetNorm.length) - Math.abs(normalizeConceptText(b.name).length - targetNorm.length));
  return included[0] || null;
}

function buildStockLookup(sectorMapData) {
  const map = new Map();
  for (const s of sectorMapData?.stocks || []) {
    const code = normalizeCode(s?.code);
    if (!/^\d{6}$/.test(code)) continue;
    const highCls = (s?.classifications || [])
      .filter((c) => (Number.isFinite(Number(c?.relevance_score)) ? Number(c.relevance_score) : 1) >= 0.8)
      .map((c) => [c.primary_sector || s.primary_sector, c.secondary_sector, ...(c.tertiary_sectors || [])].filter(Boolean).join("/"));
    const allCls = highCls.length
      ? highCls
      : (s?.classifications || []).slice(0, 1).map((c) => [c.primary_sector || s.primary_sector, c.secondary_sector].filter(Boolean).join("/"));
    const tags = Array.isArray(s?.product_tags) ? s.product_tags.slice(0, 8) : [];
    const reason = String(s?.reason || "").slice(0, 100);
    map.set(code, {
      code,
      name: String(s?.name || code).trim(),
      sectors: allCls,
      tags,
      reason,
      blob: `${s?.name || ""} ${allCls.join(" ")} ${tags.join(" ")} ${reason}`,
    });
  }
  return map;
}

function prescreenHighRelCandidates(conceptName, rootTopicTitle, candidateCodes, stockLookup) {
  const cleanLabel = `${conceptName || ""} ${rootTopicTitle || ""}`;
  const kwRule = DOMAIN_PRESCREEN_KEYWORDS.find((r) => r.match.test(cleanLabel));
  const cleanToken = String(conceptName || "").replace(/概念$/g, "").trim();

  if (candidateCodes.length <= 80 && !kwRule) {
    return candidateCodes;
  }

  const scored = [];
  for (const code of candidateCodes) {
    const info = stockLookup.get(code);
    if (!info) continue;
    let score = 0;
    if (kwRule && kwRule.re.test(info.sectors.join(" "))) score += 4;
    if (kwRule && kwRule.re.test(info.tags.join(" "))) score += 3;
    if (kwRule && kwRule.re.test(info.name)) score += 3;
    if (kwRule && kwRule.re.test(info.reason)) score += 1;
    if (cleanToken.length >= 2 && info.blob.includes(cleanToken)) score += 3;
    if (score > 0) scored.push({ code, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 160).map((x) => x.code);
}

/**
 * 复刻同花顺手机端「高相关」口径：
 * 1) 先根据主营分类与产品标签预筛掉明显无关的擦边/历史僵尸股；
 * 2) 调用 DeepSeek 批量审核（每批 45 只），只保留主营或核心产品高度相关的股票。
 */
export async function filterHighRelevanceCodes({
  conceptName,
  rootTopicTitle = "",
  candidateCodes = [],
  sectorMapData = null,
}) {
  const uniqCodes = [...new Set((candidateCodes || []).map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c)))];
  if (!uniqCodes.length) return { highRelCodes: [], quotaWarning: null, method: "empty" };

  const sm = sectorMapData || await readJsonMemo(STOCK_SECTOR_MAP_PATH, { stocks: [] });
  const stockLookup = buildStockLookup(sm);
  const prescreened = prescreenHighRelCandidates(conceptName, rootTopicTitle, uniqCodes, stockLookup);

  if (!prescreened.length) {
    return { highRelCodes: [], quotaWarning: null, method: "prescreen_empty" };
  }

  const cfg = getAiConfig();
  if (!cfg.configured) {
    return { highRelCodes: prescreened, quotaWarning: null, method: "prescreen_only" };
  }

  const kept = new Set();
  let quotaWarning = null;
  let aiSuccess = false;
  const batchSize = 45;

  for (let i = 0; i < prescreened.length; i += batchSize) {
    const batchCodes = prescreened.slice(i, i + batchSize);
    const items = batchCodes.map((c) => {
      const info = stockLookup.get(c);
      return info
        ? { code: c, name: info.name, main: info.sectors.join(";"), tags: info.tags.slice(0, 6).join(",") }
        : { code: c, name: c, main: "", tags: "" };
    });

    const systemPrompt = [
      "你是 A 股概念纯度审核助手，请复刻同花顺手机端【高相关】成分股筛选标准。",
      `请判断以下股票的主营业务或核心产品，是否与概念「${conceptName}」真正【高度相关】。`,
      "严格剔除：仅承接过一次工程/示范项目、仅参股、早年蹭过标签但主营无关、或仅为上游极通用件的股票（例如以重型石化/核电装备为主业的兰石重装，即使承接过锂电工程示范项目也绝对不属于锂电池高相关！）。",
      "严格保留：核心产品、主营收入或核心技术直接围绕该概念的真正代表性公司。",
      '严格返回 JSON 对象：{"keep":["6位代码",...]}，不要输出任何额外说明。',
    ].join("\n");

    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0.05,
          max_tokens: 600,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify({ concept: conceptName, stocks: items }) },
          ],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (res.status === 402 || /insufficient[\s_-]?balance/i.test(errText)) {
          quotaWarning = { level: "error", code: "INSUFFICIENT_BALANCE", message: "DeepSeek API 余额不足（高相关筛选已回退预筛规则），请及时充值。" };
        } else if (res.status === 429) {
          quotaWarning = { level: "warn", code: "RATE_LIMITED", message: "DeepSeek API 请求频率受限，部分概念已回退预筛规则。" };
        }
        for (const c of batchCodes) kept.add(c);
        continue;
      }
      const json = await res.json();
      const content = String(json?.choices?.[0]?.message?.content || "").trim();
      const parsed = JSON.parse(content);
      const keepList = Array.isArray(parsed?.keep) ? parsed.keep : [];
      const batchSet = new Set(batchCodes);
      for (const raw of keepList) {
        const c = normalizeCode(raw);
        if (batchSet.has(c)) kept.add(c);
      }
      aiSuccess = true;
    } catch {
      for (const c of batchCodes) kept.add(c);
    }
  }

  return {
    highRelCodes: [...kept].sort(),
    quotaWarning,
    method: aiSuccess ? "deepseek_high_rel" : "prescreen_fallback",
  };
}

/**
 * 确保指定概念的全量成分股及其【高相关核心股】已缓存至 data/concept_constituents.json。
 */
export async function ensureConceptConstituents({
  conceptName,
  sampleCode,
  rootTopicTitle,
  stockConcepts = null,
  registryState = null,
  sectorMapData = null,
  registryPath = CONCEPT_REGISTRY_PATH,
  signalDate = "",
}) {
  const cleanRoot = String(rootTopicTitle || "").trim();
  const cleanTarget = String(conceptName || cleanRoot || "").trim();
  if (!cleanTarget) return { ok: false, reason: "概念名为空" };

  const seenDate = /^\d{4}-\d{2}-\d{2}$/.test(String(signalDate || "").trim())
    ? String(signalDate).trim()
    : getTodayCstDateStr();
  const ownedRegistry = !registryState;
  const registry = registryState || await loadConceptRegistry(registryPath);
  if (!registry.linkFirstSeen || typeof registry.linkFirstSeen !== "object") {
    registry.linkFirstSeen = {};
  }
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
  let quotaWarning = null;

  const needFetchRaw = !(existing && existing.updatedAt && now - Date.parse(existing.updatedAt) < CONCEPT_TTL_MS && existing.codes.length > 0);
  if (needFetchRaw && sampleCode) {
    const candidates = Array.isArray(stockConcepts) && stockConcepts.length
      ? stockConcepts
      : await fetchStockQqConcepts(sampleCode);
    const matched = matchConceptEntry(cleanTarget, candidates) || (cleanRoot && cleanRoot !== cleanTarget ? matchConceptEntry(cleanRoot, candidates) : null);
    if (matched) {
      const codes = await fetchQqConceptMembers(matched.id);
      if (codes.length > 0) {
        matchedName = matched.name;
        existing = {
          ...(existing || {}),
          id: matched.id,
          name: matched.name,
          firstSeenDate: existing?.firstSeenDate && existing.firstSeenDate < seenDate ? existing.firstSeenDate : seenDate,
          updatedAt: new Date().toISOString(),
          codes,
        };
        registry.concepts[matched.name] = existing;
        updated = true;
      }
    }
  }

  // 自动补齐高相关核心股池（彻底替代无脑灌入 600 股大筐）
  if (matchedName && existing && Array.isArray(existing.codes) && existing.codes.length > 0) {
    const needHighRel = !Array.isArray(existing.highRelCodes) || !existing.highRelVerifiedAt;
    if (needHighRel) {
      const hr = await filterHighRelevanceCodes({
        conceptName: matchedName,
        rootTopicTitle: cleanRoot,
        candidateCodes: existing.codes,
        sectorMapData,
      });
      existing.highRelCodes = hr.highRelCodes;
      existing.highRelCount = hr.highRelCodes.length;
      existing.highRelMethod = hr.method;
      existing.highRelVerifiedAt = new Date().toISOString();
      if (hr.quotaWarning) quotaWarning = hr.quotaWarning;
      registry.concepts[matchedName] = existing;
      updated = true;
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
    if (!registry.linkFirstSeen[cleanRoot] || typeof registry.linkFirstSeen[cleanRoot] !== "object") {
      registry.linkFirstSeen[cleanRoot] = {};
    }
    const prevSeen = registry.linkFirstSeen[cleanRoot][matchedName];
    if (!prevSeen || seenDate < prevSeen) {
      registry.linkFirstSeen[cleanRoot][matchedName] = seenDate;
      updated = true;
    }
  }

  if (updated && ownedRegistry) {
    saveConceptRegistryAtomic(registry, registryPath);
  }

  return {
    ok: Boolean(matchedName),
    conceptName: matchedName,
    membersCount: Array.isArray(existing?.highRelCodes) ? existing.highRelCodes.length : (existing?.codes?.length || 0),
    rawCount: existing?.codes?.length || 0,
    updated,
    quotaWarning,
  };
}

export function persistConceptRegistry(registry, filePath = CONCEPT_REGISTRY_PATH) {
  return saveConceptRegistryAtomic(registry, filePath);
}
