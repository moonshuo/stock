import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateJsonMemo, readJsonMemo } from "./json-store.js";
import { normalizeCode } from "../app/lib/sectorSystem.js";
import { createNode, validateTopics } from "../app/lib/topicTree.js";
import { isConceptLinkAllowed } from "./concept-registry.js";

const ROOT = process.cwd();
export const AI_DECISIONS_PATH = path.join(ROOT, "data", "ai_topic_decisions.json");
export const TOPIC_LIFECYCLE_PATH = path.join(ROOT, "data", "topic_membership_lifecycle.json");
const CUSTOM_TOPICS_PATH = path.join(ROOT, "data", "custom_topics.json");
const UNCLASSIFIED_TITLE = "未分类题材库";
const EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);

const BALANCE_TTL_MS = 10 * 60 * 1000;
let balanceMemo = null;

// 泛标签硬过滤（不代表具体行业/炒作题材）
const GENERIC_REASON_RE =
  /^(?:业绩(?:增长|预增|预盈|反转|超预期|暴增|改善)|扭亏(?:为盈)?|净利润(?:增长|预增)|营收增长|国企改革|央企改革|地方国企|央企|中字头|超跌(?:反弹|修复)?|低价(?:股)?|小盘(?:股)?|微盘(?:股)?|回购|增持|股权转让|实控人变更|控股权变更|控制权变更|定增|再融资|资产注入|并购重组|资产重组|澄清(?:公告)?|无[\s\S]*业务|新股|次新股|注册制次新|高送转|分红|高股息|ST|摘帽|摘星|撤销风险警示|破净(?:股)?|参股|战略合作|签署合作|订单|中标|回购股份|股票回购|举牌|债转股|出海|外销|一带一路|专精特新|人民币贬值|北向|融资融券|深股通|沪股通|三季报|年报|中报|一季报|预告)$/i;

const SYNONYM_FALLBACK_RULES = [
  { re: /可控核聚变|核聚变|托卡马克|超导磁体/, rootTopic: "可控核聚变", subGroup: null, conceptHint: "可控核聚变" },
  { re: /锂电池|固态电池|钠离子电池|钠电池|磷酸铁锂|三元锂|电解液|隔膜|正极|负极|锂矿|储能电池|动力电池|电池/, rootTopic: "电池", subGroupFromMatch: true, conceptHint: "锂电池" },
  { re: /人形机器人|减速器|丝杠|谐波|灵巧手|具身智能|工业机器人|机器人/, rootTopic: "人形机器人", subGroupFromMatch: true, conceptHint: "机器人概念" },
  { re: /量子科技|量子通信|量子计算|量子安全/, rootTopic: "量子科技", subGroup: null, conceptHint: "量子科技" },
  { re: /光刻机|光刻胶|半导体设备|芯片制造|国产替代/, rootTopic: "国产替代光刻机", subGroupFromMatch: true, conceptHint: "光刻机" },
  { re: /商业航天|火箭|卫星互联网|低轨卫星/, rootTopic: "商业航天", subGroupFromMatch: true, conceptHint: "商业航天" },
  { re: /光纤|光通信|光模块|CPO/, rootTopic: "光纤", subGroupFromMatch: true, conceptHint: "光通信" },
  { re: /算力|液冷|数据中心|AIDC|服务器|智算/, rootTopic: "算力", subGroupFromMatch: true, conceptHint: "算力租赁" },
  { re: /稀土|永磁/, rootTopic: "稀土永磁", subGroup: null, conceptHint: "稀土永磁" },
  { re: /创新药|ADC|GLP|减肥药|CXO/, rootTopic: "创新药", subGroupFromMatch: true, conceptHint: "创新药" },
  { re: /AI短剧|短剧|影视|传媒|游戏|文化传媒|IP/, rootTopic: "文化传媒", subGroupFromMatch: true, conceptHint: "短剧游戏" },
  { re: /旅游|酒店|景区|免税|冰雪/, rootTopic: "消费旅游", subGroupFromMatch: true, conceptHint: "旅游" },
  { re: /房地产|地产|物业|城中村|保障房/, rootTopic: "房地产", subGroupFromMatch: true, conceptHint: "房地产" },
  { re: /汽车|新能源汽车|自动驾驶|智能驾驶|汽配|汽车胶管/, rootTopic: "汽车", subGroupFromMatch: true, conceptHint: "新能源车" },
  { re: /PCB|覆铜板|印制电路/, rootTopic: "pcb", subGroup: null, conceptHint: "PCB概念" },
  { re: /化工|化肥|磷化工|氟化工|染料|农药/, rootTopic: "化工", subGroupFromMatch: true, conceptHint: "化学原料" },
];

export function filterGenericReasonTags(reasonType = "") {
  const parts = String(reasonType || "")
    .split(/[+＋、,，;；/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const kept = [];
  for (const part of parts) {
    if (part.length < 2) continue;
    if (GENERIC_REASON_RE.test(part)) continue;
    if (/^(?:拟|涉及|受益|旗下|参股|持有|公告|回复|获|获批)/.test(part)) continue;
    kept.push(part);
  }
  return kept;
}

export function getAiConfig() {
  const apiKey = String(process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY || "").trim();
  const baseUrl = String(process.env.AI_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
  const model = String(process.env.AI_MODEL || "deepseek-chat").trim();
  return { configured: Boolean(apiKey), apiKey, baseUrl, model };
}

export function classifyQuotaError(status, message = "") {
  const msg = String(message || "");
  if (status === 402 || /insufficient[\s_-]?balance|balance.*not enough|quota.*exceed|credit.*exhaust/i.test(msg)) {
    return {
      level: "error",
      code: "INSUFFICIENT_BALANCE",
      message: "DeepSeek API 余额不足（已自动回退到规则归类），请及时充值后再试。",
    };
  }
  if (status === 429 || /rate[\s_-]?limit|too many requests/i.test(msg)) {
    return {
      level: "warn",
      code: "RATE_LIMITED",
      message: "DeepSeek API 请求频率受限或额度紧张，请稍后再试。",
    };
  }
  if (status === 401 || /invalid[\s_-]?api[\s_-]?key|authentication/i.test(msg)) {
    return {
      level: "error",
      code: "INVALID_KEY",
      message: "DeepSeek API Key 无效或已失效，请检查 /etc/stock-site/ai.env 配置。",
    };
  }
  return null;
}

/**
 * 查询 DeepSeek 账户余额并生成额度预警（10 分钟内存缓存）。
 */
export async function checkDeepSeekBalance({ force = false } = {}) {
  const cfg = getAiConfig();
  if (!cfg.configured) {
    return {
      configured: false,
      model: cfg.model,
      isAvailable: false,
      totalBalance: null,
      currency: "CNY",
      quotaWarning: {
        level: "warn",
        code: "NOT_CONFIGURED",
        message: "尚未配置 DeepSeek API Key，当前仅使用本地规则归类。",
      },
    };
  }
  if (!force && balanceMemo && Date.now() - balanceMemo.fetchedAt < BALANCE_TTL_MS) {
    return balanceMemo.data;
  }
  try {
    const balanceUrl = cfg.baseUrl.replace(/\/v1$/i, "") + "/user/balance";
    const res = await fetch(balanceUrl, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const warn = classifyQuotaError(res.status, errText) || {
        level: "warn",
        code: "BALANCE_CHECK_FAILED",
        message: `DeepSeek 余额查询失败（HTTP ${res.status}）`,
      };
      const data = { configured: true, model: cfg.model, isAvailable: null, totalBalance: null, currency: "CNY", quotaWarning: warn };
      balanceMemo = { fetchedAt: Date.now(), data };
      return data;
    }
    const json = await res.json();
    const isAvailable = Boolean(json?.is_available);
    const info = Array.isArray(json?.balance_infos) ? json.balance_infos[0] : null;
    const totalBalance = info ? Number(info.total_balance) : null;
    const currency = info?.currency || "CNY";

    let quotaWarning = null;
    if (!isAvailable || (Number.isFinite(totalBalance) && totalBalance <= 0)) {
      quotaWarning = {
        level: "error",
        code: "INSUFFICIENT_BALANCE",
        message: `DeepSeek API 余额已耗尽（当前余额 ${totalBalance ?? 0} ${currency}），请及时充值！`,
      };
    } else if (Number.isFinite(totalBalance) && totalBalance <= 2.0) {
      quotaWarning = {
        level: "warn",
        code: "LOW_BALANCE",
        message: `DeepSeek API 余额偏低（当前剩余 ${totalBalance.toFixed(2)} ${currency}），建议及时充值以免影响自动归类。`,
      };
    }

    const data = {
      configured: true,
      model: cfg.model,
      isAvailable,
      totalBalance: Number.isFinite(totalBalance) ? totalBalance : null,
      currency,
      quotaWarning,
    };
    balanceMemo = { fetchedAt: Date.now(), data };
    return data;
  } catch (error) {
    return {
      configured: true,
      model: cfg.model,
      isAvailable: null,
      totalBalance: null,
      currency: "CNY",
      quotaWarning: {
        level: "warn",
        code: "NETWORK_ERROR",
        message: `暂时无法连接 DeepSeek 查询余额：${error.message}`,
      },
    };
  }
}

export async function loadAiDecisions() {
  const raw = await readJsonMemo(AI_DECISIONS_PATH, { version: 1, decisions: {} });
  return {
    version: 1,
    decisions: raw?.decisions && typeof raw.decisions === "object" ? raw.decisions : {},
  };
}

export function saveAiDecisionsAtomic(store) {
  mkdirSync(path.dirname(AI_DECISIONS_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(AI_DECISIONS_PATH), ".ai_topic_decisions.writing.json");
  writeFileSync(stagePath, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), decisions: store.decisions || {} }), "utf8");
  renameSync(stagePath, AI_DECISIONS_PATH);
  invalidateJsonMemo(AI_DECISIONS_PATH);
}

/**
 * 规则同义词回退（AI 不可用或余额不足时兜底）。
 */
export function fallbackRuleClassify({ reasonType = "", existingRootTopics = [], qqConcepts = [] }) {
  const filtered = filterGenericReasonTags(reasonType);
  const joined = filtered.join("+");
  const topicSet = new Set(existingRootTopics);

  for (const rule of SYNONYM_FALLBACK_RULES) {
    if (rule.re.test(joined)) {
      const matchedTag = filtered.find((t) => rule.re.test(t)) || "";
      const subGroup = rule.subGroup !== undefined
        ? rule.subGroup
        : (rule.subGroupFromMatch && matchedTag && matchedTag !== rule.rootTopic ? matchedTag : null);
      const conceptName = qqConcepts.find((c) => c === rule.conceptHint || c.includes(rule.rootTopic)) || rule.conceptHint || rule.rootTopic;
      return {
        rootTopic: rule.rootTopic,
        subGroup,
        conceptName,
        filteredTags: filtered,
        reason: `规则匹配「${matchedTag || rule.rootTopic}」${topicSet.has(rule.rootTopic) ? "归入已有题材" : "新建题材"}`,
        source: "rule_fallback",
      };
    }
  }

  const pick = filtered[0] || "";
  if (!pick) return null;
  const conceptName = qqConcepts.find((c) => c.includes(pick) || pick.includes(c.replace(/概念$/, ""))) || pick;
  return {
    rootTopic: pick,
    subGroup: null,
    conceptName,
    filteredTags: filtered,
    reason: `规则提取首个非泛标签「${pick}」`,
    source: "rule_fallback",
  };
}

/**
 * 调用 DeepSeek 对单只股票进行核心炒作题材提炼与同义归并（带永久缓存与额度不足提示）。
 */
export async function classifyStockWithAI({
  code,
  name,
  reasonType = "",
  existingRootTopics = [],
  qqConcepts = [],
  primarySectorHint = "",
  decisionsStore = null,
}) {
  const normCode = normalizeCode(code);
  const filteredTags = filterGenericReasonTags(reasonType);
  const decisionKey = `${normCode}|${filteredTags.join("+")}`;

  if (decisionsStore?.decisions?.[decisionKey]) {
    const cached = decisionsStore.decisions[decisionKey];
    if (cached?.rootTopic) {
      return { ...cached, cached: true, quotaWarning: null };
    }
  }

  const cfg = getAiConfig();
  let quotaWarning = null;

  if (cfg.configured && (filteredTags.length > 0 || qqConcepts.length > 0)) {
    const systemPrompt = [
      "你是 A 股短线题材归类助手。你的任务是从股票的同花顺异动解读和概念列表中，提炼出【唯一最核心的当日短线炒作主线题材】，并优先合并到用户已有的题材大类中，严禁碎片化重复建题材。",
      "严格遵守以下规则：",
      "1. 自动忽略泛标签（如业绩增长、国企改革、超跌修复、低价、回购、股权转让、中字头、澄清公告等）。",
      "2. 当异动解读有多个词时（例如「网络安全+版权服务+彩票印制」），只选当日最具板块效应和短线辨识度的核心主线（如「网络安全」）。",
      "3. 优先归入「已有根题材列表」中的大类：如果属于已有大类的同义词或细分方向（例如锂电池/固态电池/储能电池/锂矿必须归入「电池」，减速器/丝杠/具身智能必须归入「人形机器人」，影视/短剧必须归入「文化传媒」），则 rootTopic 必须填写已有根题材的【完全相同名称】，同时把具体细分方向填写到 subGroup（如 subGroup: \"固态电池\"）；如果就是该根题材本身（如「可控核聚变」），subGroup 填 null。",
      "4. 只有当现有根题材完全没有对应大类时，才新建一个 2~6 字简洁规范的新 rootTopic（如「网络安全」），此时 subGroup 填 null。",
      "5. conceptName 尽量从「该股腾讯概念列表」中挑选【完全一致】的一个最核心概念名，用于拉取全量成分股；若无匹配则填最接近的规范概念名。",
      "必须严格返回 JSON 对象，不要附加 markdown 或多余说明：",
      '{"rootTopic":"string","subGroup":"string|null","conceptName":"string","confidence":0.0,"reason":"简短中文理由"}',
    ].join("\n");

    const userPrompt = JSON.stringify({
      code: normCode,
      name,
      filteredReasonTags: filteredTags,
      rawReasonType: reasonType,
      primarySectorHint,
      existingRootTopics,
      qqConcepts: qqConcepts.slice(0, 25),
    });

    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0.1,
          max_tokens: 220,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        quotaWarning = classifyQuotaError(res.status, errText) || {
          level: "warn",
          code: `HTTP_${res.status}`,
          message: `DeepSeek 调用失败（HTTP ${res.status}），已自动回退到规则归类。`,
        };
      } else {
        const json = await res.json();
        const content = String(json?.choices?.[0]?.message?.content || "").trim();
        const parsed = JSON.parse(content);
        const rootTopic = String(parsed?.rootTopic || "").trim();
        if (rootTopic && !EXCLUDED_ROOT_TITLES.has(rootTopic)) {
          const rawSub = parsed?.subGroup ? String(parsed.subGroup).trim() : null;
          const subGroup = rawSub && rawSub !== rootTopic && rawSub !== "null" ? rawSub : null;
          const decision = {
            code: normCode,
            name,
            rootTopic,
            subGroup,
            conceptName: String(parsed?.conceptName || rootTopic).trim(),
            confidence: Number(parsed?.confidence) || 0.8,
            reason: String(parsed?.reason || "").trim(),
            filteredTags,
            source: "deepseek",
            model: cfg.model,
            updatedAt: new Date().toISOString(),
          };
          if (decisionsStore) decisionsStore.decisions[decisionKey] = decision;
          return { ...decision, cached: false, quotaWarning: null };
        }
      }
    } catch (error) {
      quotaWarning = classifyQuotaError(0, error?.message || "") || {
        level: "warn",
        code: "AI_PARSE_OR_NETWORK",
        message: `DeepSeek 归类异常：${error.message}（已回退规则归类）`,
      };
    }
  }

  const fallback = fallbackRuleClassify({ reasonType, existingRootTopics, qqConcepts });
  if (!fallback) return { rootTopic: null, quotaWarning };
  return {
    code: normCode,
    name,
    ...fallback,
    updatedAt: new Date().toISOString(),
    cached: false,
    quotaWarning,
  };
}

/**
 * 将归类决策写入 custom_topics 树结构（支持自动创建新根题材与归入已有根题材下的子分组）。
 */
export function applyClassificationToTopics(topicsData, decision, stock) {
  const code = normalizeCode(stock?.code || decision?.code);
  const name = String(stock?.name || decision?.name || code).trim();
  const rootTitle = String(decision?.rootTopic || "").trim();
  const subTitle = decision?.subGroup ? String(decision.subGroup).trim() : null;
  if (!/^\d{6}$/.test(code) || !rootTitle || EXCLUDED_ROOT_TITLES.has(rootTitle)) {
    return { changed: false, createdRoot: false, createdSubGroup: false };
  }

  const topics = topicsData.topics;
  const nowIso = new Date().toISOString();
  let createdRoot = false;
  let createdSubGroup = false;

  // 查找或创建根题材（新题材插到「未分类题材库」之前）
  let rootNode = topics.find((t) => t && !t.dynamic && String(t.title || "").trim() === rootTitle);
  if (!rootNode) {
    rootNode = createNode(rootTitle, "text", null);
    const unclassifiedIdx = topics.findIndex((t) => String(t?.title || "").trim() === UNCLASSIFIED_TITLE);
    if (unclassifiedIdx >= 0) topics.splice(unclassifiedIdx, 0, rootNode);
    else topics.push(rootNode);
    createdRoot = true;
  }

  // 检查是否已在该根题材树下
  const containsCode = (node) => {
    if (!node) return false;
    if (node.node_type === "stock" && normalizeCode(node.stock_code) === code) return true;
    return (node.children || []).some(containsCode);
  };
  let addedStock = false;
  if (!containsCode(rootNode)) {
    let targetParent = rootNode;
    if (subTitle && subTitle !== rootTitle) {
      let subNode = (rootNode.children || []).find(
        (ch) => ch && ch.node_type === "text" && String(ch.title || "").trim() === subTitle,
      );
      if (!subNode) {
        subNode = createNode(subTitle, "text", null);
        rootNode.children.push(subNode);
        createdSubGroup = true;
      }
      targetParent = subNode;
    }
    const stockNode = createNode(name, "stock", code);
    targetParent.children.push(stockNode);
    targetParent.collapsed = false;
    targetParent.updated_at = nowIso;
    rootNode.collapsed = false;
    rootNode.updated_at = nowIso;
    addedStock = true;
  }

  // 从「未分类题材库」移除该股（如果存在）
  let removedFromUnclassified = false;
  const unclassifiedRoot = topics.find((t) => String(t?.title || "").trim() === UNCLASSIFIED_TITLE);
  if (unclassifiedRoot) {
    const prune = (node) => {
      if (!Array.isArray(node?.children)) return;
      const before = node.children.length;
      node.children = node.children.filter(
        (ch) => !(ch && ch.node_type === "stock" && normalizeCode(ch.stock_code) === code),
      );
      if (node.children.length < before) {
        removedFromUnclassified = true;
        node.updated_at = nowIso;
      }
      for (const ch of node.children) prune(ch);
    };
    prune(unclassifiedRoot);
  }

  return {
    changed: createdRoot || createdSubGroup || addedStock || removedFromUnclassified,
    createdRoot,
    createdSubGroup,
    addedStock,
    removedFromUnclassified,
  };
}

export function saveCustomTopicsAtomic(topicsData) {
  validateTopics(topicsData);
  mkdirSync(path.dirname(CUSTOM_TOPICS_PATH), { recursive: true });
  if (existsSync(CUSTOM_TOPICS_PATH)) {
    copyFileSync(CUSTOM_TOPICS_PATH, `${CUSTOM_TOPICS_PATH}.backup`);
  }
  const stagePath = path.join(path.dirname(CUSTOM_TOPICS_PATH), ".custom_topics.writing.json");
  writeFileSync(stagePath, JSON.stringify(topicsData), "utf8");
  renameSync(stagePath, CUSTOM_TOPICS_PATH);
  invalidateJsonMemo(CUSTOM_TOPICS_PATH);
}

export async function loadTopicLifecycle() {
  const raw = await readJsonMemo(TOPIC_LIFECYCLE_PATH, { version: 1, members: {} });
  return {
    version: 1,
    members: raw?.members && typeof raw.members === "object" ? raw.members : {},
  };
}

export function saveTopicLifecycleAtomic(store) {
  mkdirSync(path.dirname(TOPIC_LIFECYCLE_PATH), { recursive: true });
  const stagePath = path.join(path.dirname(TOPIC_LIFECYCLE_PATH), ".topic_membership_lifecycle.writing.json");
  writeFileSync(
    stagePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), members: store.members || {} }),
    "utf8",
  );
  renameSync(stagePath, TOPIC_LIFECYCLE_PATH);
  invalidateJsonMemo(TOPIC_LIFECYCLE_PATH);
}

/**
 * 判定归属生命周期类型：
 * - permanent（持久核心）：位于高相关核心概念股池 highRelCodes，或与静态高关联主业强匹配；
 * - transient（短期炒作）：仅因当日异动临时归入，后续换线或超过 30 个交易日未异动将自动删除。
 */
export function determineMembershipKind({
  code,
  rootTopic,
  conceptRegistry = null,
  sectorMapData = null,
}) {
  const normCode = normalizeCode(code);
  const cleanRoot = String(rootTopic || "").trim();
  if (!normCode || !cleanRoot) return "transient";

  // 1) 检查是否位于对应概念的高相关核心股池
  const links = conceptRegistry?.topicConceptLinks?.[cleanRoot] || [];
  const conceptsToCheck = new Set([...links, cleanRoot]);
  for (const cName of conceptsToCheck) {
    const entry = conceptRegistry?.concepts?.[cName];
    if (Array.isArray(entry?.highRelCodes) && entry.highRelCodes.includes(normCode)) {
      return "permanent";
    }
  }

  // 2) 检查静态高关联主业是否直接匹配根题材名
  const stock = (sectorMapData?.stocks || []).find((s) => normalizeCode(s?.code) === normCode);
  if (stock) {
    const highRelBlob = (stock.classifications || [])
      .filter((c) => (Number.isFinite(Number(c?.relevance_score)) ? Number(c.relevance_score) : 1) >= 0.8)
      .map((c) => [c.primary_sector, c.secondary_sector, ...(c.tertiary_sectors || [])].filter(Boolean).join(" "))
      .join(" ");
    const cleanToken = cleanRoot.replace(/概念$/g, "");
    if (cleanToken.length >= 2 && highRelBlob.includes(cleanToken)) {
      return "permanent";
    }
  }

  return "transient";
}

/**
 * 从指定根题材（含全部子分组）移除股票，并顺带清理被删空的子分组。
 */
export function removeStockFromTopic(topicsData, rootTitle, code) {
  const normCode = normalizeCode(code);
  const root = (topicsData?.topics || []).find(
    (t) => t && !t.dynamic && String(t.title || "").trim() === String(rootTitle || "").trim(),
  );
  if (!root || !normCode) return false;
  const nowIso = new Date().toISOString();
  let removed = false;

  const pruneNode = (node, isRoot) => {
    if (!Array.isArray(node?.children)) return;
    const nextChildren = [];
    for (const ch of node.children) {
      if (!ch) continue;
      if (ch.node_type === "stock" && normalizeCode(ch.stock_code) === normCode) {
        removed = true;
        continue;
      }
      pruneNode(ch, false);
      // 顺带删除被掏空的 text 子分组（只对子节点执行，保留根题材本身）
      if (ch.node_type === "text" && ch.children.length === 0) {
        continue;
      }
      nextChildren.push(ch);
    }
    if (nextChildren.length !== node.children.length) {
      node.children = nextChildren;
      node.updated_at = nowIso;
    }
  };
  pruneNode(root, true);
  return removed;
}

/**
 * 规则 A · 异动换线淘汰：
 * 当某只登记为 transient（短期炒作）的股票再次触发同花顺异动解读时，
 * 如果新解读不再提及旧题材，则自动将该股从旧题材删除。
 */
export function reconcileTransientOnNewSignal({
  topicsData,
  lifecycleStore,
  code,
  newRootTopic = null,
  rawReason = "",
  signalDate,
}) {
  const normCode = normalizeCode(code);
  const members = lifecycleStore?.members || {};
  const removedTopics = [];
  let changed = false;
  const reasonText = String(rawReason || "");

  for (const [key, entry] of Object.entries(members)) {
    if (!entry || normalizeCode(entry.code) !== normCode) continue;
    const oldRoot = String(entry.rootTopic || "").trim();
    if (!oldRoot) continue;
    const stillSameOrMentioned =
      (newRootTopic && oldRoot === newRootTopic) ||
      (oldRoot.length >= 2 && reasonText.includes(oldRoot.replace(/概念$/g, "")));

    if (stillSameOrMentioned) {
      if (signalDate && (!entry.lastSignalDate || signalDate > entry.lastSignalDate)) {
        entry.lastSignalDate = signalDate;
        entry.lastReason = reasonText || entry.lastReason;
        changed = true;
      }
      continue;
    }

    if (entry.kind === "transient" && reasonText.trim().length > 0) {
      const didRemove = removeStockFromTopic(topicsData, oldRoot, normCode);
      delete members[key];
      removedTopics.push({ code: normCode, name: entry.name || normCode, rootTopic: oldRoot, reason: "异动换线不再提及" });
      if (didRemove) changed = true;
    }
  }
  return { changed, removedTopics };
}

/**
 * 规则 B · 超过 N 个交易日（默认 30）未再因该题材异动的短期炒作股自动过期清理。
 * 绝不删除 permanent（持久高相关核心）及未登记在生命周期表中的手工股票。
 */
export function pruneExpiredTransientMembers({
  topicsData,
  lifecycleStore,
  tradingDays = [],
  currentDate,
  maxIdleTradingDays = 30,
}) {
  const members = lifecycleStore?.members || {};
  const sortedDays = [...new Set(tradingDays || [])].sort();
  const curIdx = sortedDays.indexOf(currentDate) >= 0
    ? sortedDays.indexOf(currentDate)
    : sortedDays.filter((d) => d <= currentDate).length - 1;
  if (curIdx < 0) return { changed: false, prunedItems: [] };

  const prunedItems = [];
  let changed = false;

  for (const [key, entry] of Object.entries(members)) {
    if (!entry || entry.kind !== "transient" || !entry.lastSignalDate) continue;
    let lastIdx = sortedDays.indexOf(entry.lastSignalDate);
    if (lastIdx < 0) lastIdx = sortedDays.filter((d) => d <= entry.lastSignalDate).length - 1;
    if (lastIdx < 0) continue;

    const gapDays = curIdx - lastIdx;
    if (gapDays > maxIdleTradingDays) {
      const didRemove = removeStockFromTopic(topicsData, entry.rootTopic, entry.code);
      delete members[key];
      prunedItems.push({
        code: entry.code,
        name: entry.name || entry.code,
        rootTopic: entry.rootTopic,
        lastSignalDate: entry.lastSignalDate,
        idleTradingDays: gapDays,
        reason: `超${maxIdleTradingDays}交易日未再异动`,
      });
      if (didRemove) changed = true;
    }
  }
  return { changed, prunedItems };
}

const PIT_EXCLUDED_ROOT_TITLES = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);

function tradingGapDays(sortedDays, fromDate, toDate) {
  if (!fromDate || !toDate) return Infinity;
  if (fromDate === toDate) return 0;
  if (Array.isArray(sortedDays) && sortedDays.length > 0) {
    let toIdx = sortedDays.indexOf(toDate);
    if (toIdx < 0) toIdx = sortedDays.filter((d) => d <= toDate).length - 1;
    let fromIdx = sortedDays.indexOf(fromDate);
    if (fromIdx < 0) fromIdx = sortedDays.filter((d) => d <= fromDate).length - 1;
    if (toIdx >= 0 && fromIdx >= 0) return toIdx - fromIdx;
  }
  const ms = Date.parse(toDate) - Date.parse(fromDate);
  if (!Number.isFinite(ms)) return Infinity;
  return Math.round((ms / 86400000) * (5 / 7));
}

/**
 * 纯函数 · 点时题材还原（严格零未来函数）：
 * 仅保留手工/永久高相关股，以及 firstSeenDate <= asOfDate 且距 asOfDate 不超过 maxIdleTradingDays 的短期炒作股，
 * 并按时间正序重放 <= asOfDate 的历史异动记录（ths_reason_history + ai_topic_decisions）还原当时有效题材与换线。
 */
export function buildPointInTimeTopics({
  topicsData,
  lifecycleStore = { version: 1, members: {} },
  historyStore = { version: 1, byDate: {} },
  decisionsStore = { version: 1, decisions: {} },
  tradingDays = [],
  asOfDate = "",
  maxIdleTradingDays = 30,
  useRuleFallback = false,
} = {}) {
  const cloned = structuredClone(topicsData || { version: 1, topics: [] });
  const signalMetaByCode = new Map();
  const activatedConcepts = new Map();
  const cleanAsOf = String(asOfDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanAsOf)) {
    return { topicsData: cloned, signalMetaByCode, activatedConcepts };
  }

  const sortedDays = [...new Set(tradingDays || [])].sort();
  const liveMembers = lifecycleStore?.members || {};
  const pitLifecycle = { version: 1, members: {} };

  // 1) 剔除未来（firstSeenDate > asOfDate）的 transient 短期题材股，构造截至 asOfDate 的生命周期底表
  for (const [key, entry] of Object.entries(liveMembers)) {
    if (!entry || !entry.code || !entry.rootTopic) continue;
    if (entry.kind === "transient" && entry.firstSeenDate && entry.firstSeenDate > cleanAsOf) {
      removeStockFromTopic(cloned, entry.rootTopic, entry.code);
      continue;
    }
    if (!entry.firstSeenDate || entry.firstSeenDate <= cleanAsOf) {
      pitLifecycle.members[key] = structuredClone(entry);
    }
  }

  // 2) 正序重放 <= asOfDate 且在 maxIdleTradingDays 窗口内的历史异动归类（包含已被今日清理掉的历史短期炒作股）
  const decisions = decisionsStore?.decisions || {};
  const byDate = historyStore?.byDate || {};
  const eligibleDates = Object.keys(byDate)
    .filter((d) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > cleanAsOf) return false;
      const gap = tradingGapDays(sortedDays, d, cleanAsOf);
      return gap >= 0 && gap <= maxIdleTradingDays;
    })
    .sort((a, b) => a.localeCompare(b));

  for (const d of eligibleDates) {
    const dayMap = byDate[d];
    if (!dayMap || typeof dayMap !== "object") continue;
    for (const [rawCode, info] of Object.entries(dayMap)) {
      const code = normalizeCode(rawCode);
      const reason = String(info?.reason || "").trim();
      if (!code || !reason) continue;
      let decision = decisions[`${code}|${reason}`];
      if ((!decision || !decision.rootTopic) && useRuleFallback) {
        const existingRoots = (cloned.topics || [])
          .filter((t) => t && !t.dynamic && !PIT_EXCLUDED_ROOT_TITLES.has(String(t.title || "").trim()))
          .map((t) => String(t.title || "").trim())
          .filter(Boolean);
        const fb = fallbackRuleClassify({ reasonType: reason, existingRootTopics: existingRoots, qqConcepts: [] });
        if (fb?.rootTopic) {
          decision = { ...fb, code, name: String(info?.name || code).trim() || code, source: "rule_fallback" };
        }
      }
      if (!decision || !decision.rootTopic) continue;
      const cands = [decision.resolvedConceptName, decision.conceptName, decision.rootTopic]
        .map((s) => String(s || "").trim())
        .filter(Boolean);
      if (cands.length > 0) {
        let cSet = activatedConcepts.get(decision.rootTopic);
        if (!cSet) {
          cSet = new Set();
          activatedConcepts.set(decision.rootTopic, cSet);
        }
        for (const cn of cands) cSet.add(cn);
      }
      const name = String(info?.name || decision.name || code).trim() || code;

      // 还原历史当天的规则 A（异动换线移除旧 transient 题材）
      const rec = reconcileTransientOnNewSignal({
        topicsData: cloned,
        lifecycleStore: pitLifecycle,
        code,
        newRootTopic: decision.rootTopic,
        rawReason: reason,
        signalDate: d,
      });
      if (rec.removedTopics?.length && signalMetaByCode.has(code)) {
        const metaMap = signalMetaByCode.get(code);
        for (const rem of rec.removedTopics) {
          if (rem?.rootTopic) metaMap.delete(rem.rootTopic);
        }
      }

      applyClassificationToTopics(cloned, decision, { code, name });

      const lcKey = `${code}|${decision.rootTopic}`;
      const prev = pitLifecycle.members[lcKey];
      pitLifecycle.members[lcKey] = {
        code,
        name,
        rootTopic: decision.rootTopic,
        subGroup: decision.subGroup || prev?.subGroup || null,
        kind: prev?.kind === "permanent" ? "permanent" : "transient",
        firstSeenDate: prev?.firstSeenDate && prev.firstSeenDate < d ? prev.firstSeenDate : d,
        lastSignalDate: prev?.lastSignalDate && prev.lastSignalDate > d ? prev.lastSignalDate : d,
        lastReason: reason,
      };

      let metaMap = signalMetaByCode.get(code);
      if (!metaMap) {
        metaMap = new Map();
        signalMetaByCode.set(code, metaMap);
      }
      metaMap.set(decision.rootTopic, {
        rootTopic: decision.rootTopic,
        subGroup: decision.subGroup || null,
        signalDate: d,
        reason,
        source: decision.source || "ai",
      });
    }
  }

  // 3) 仅清理截至 asOfDate 当时就已经过期（> maxIdleTradingDays）的短期炒作股
  const exp = pruneExpiredTransientMembers({
    topicsData: cloned,
    lifecycleStore: pitLifecycle,
    tradingDays: sortedDays,
    currentDate: cleanAsOf,
    maxIdleTradingDays,
  });
  if (exp.prunedItems?.length) {
    for (const rem of exp.prunedItems) {
      const metaMap = signalMetaByCode.get(rem.code);
      if (metaMap && rem.rootTopic) metaMap.delete(rem.rootTopic);
    }
  }

  return { topicsData: cloned, signalMetaByCode, activatedConcepts };
}

/**
 * 从点时题材树中提取单只股票所属的大题材列表（自动排除管理分组并附带异动日期/原因元数据）。
 */
export function extractStockTopicsFromTree(topicsData, code, signalMetaByCode = null) {
  const normCode = normalizeCode(code);
  if (!normCode) return [];
  const metaMap = signalMetaByCode instanceof Map ? signalMetaByCode.get(normCode) : null;
  const results = [];
  const seen = new Set();

  for (const root of topicsData?.topics || []) {
    if (!root || root.dynamic) continue;
    const topicTitle = String(root.title || "").trim();
    if (!topicTitle || PIT_EXCLUDED_ROOT_TITLES.has(topicTitle)) continue;
    const walk = (node, pathArr) => {
      if (!node) return;
      if (node.node_type === "stock") {
        if (normalizeCode(node.stock_code) === normCode) {
          const subPath = pathArr.slice(1).join(" / ");
          const key = `${topicTitle}|${subPath}`;
          if (!seen.has(key)) {
            seen.add(key);
            const meta = metaMap?.get(topicTitle) || null;
            results.push({
              topicTitle,
              subPath,
              signalDate: meta?.signalDate || null,
              reason: meta?.reason || "",
              source: meta?.source || null,
            });
          }
        }
        return;
      }
      const nextPath = node.title ? [...pathArr, String(node.title).trim()] : pathArr;
      for (const ch of node.children || []) walk(ch, nextPath);
    };
    walk(root, []);
  }
  return results;
}

/**
 * 剥离自定义题材树中的短期炒作股（kind === "transient"），保留真正持久的高相关核心股（kind === "permanent"）与手工静态成员。
 * 移除后若某个非手工子分组/根题材变为空节点，则一并清理，防止后续回测时残留未来新建的空题材。
 */
export function stripLifecycleMembersFromTopics(topicsData, lifecycleStore = { version: 1, members: {} }) {
  const cloned = structuredClone(topicsData || { version: 1, topics: [] });
  const members = lifecycleStore?.members || {};
  const removedKeys = new Set();
  for (const entry of Object.values(members)) {
    if (!entry?.code || !entry?.rootTopic) continue;
    // 真正持久的高相关核心股保留不动，仅剥离短期炒作股（transient）
    if (entry.kind !== "transient") continue;
    removeStockFromTopic(cloned, entry.rootTopic, entry.code);
    removedKeys.add(`${normalizeCode(entry.code)}|${entry.rootTopic}`);
  }

  const pruneEmptyNodes = (list) => {
    const out = [];
    for (const node of list || []) {
      if (!node) continue;
      if (node.node_type === "stock") {
        out.push(node);
        continue;
      }
      if (node.dynamic) {
        out.push(node);
        continue;
      }
      const nextChildren = pruneEmptyNodes(node.children || []);
      if (nextChildren.length > 0) {
        out.push({ ...node, children: nextChildren });
      }
    }
    return out;
  };
  cloned.topics = pruneEmptyNodes(cloned.topics || []);
  return { topicsData: cloned, removedCount: removedKeys.size };
}

/**
 * 构造截至 asOfDate 的点时概念池（严格过滤 linkFirstSeen > asOfDate 的概念链接与 firstSeenDate > asOfDate 的概念）。
 * 彻底杜绝“先跑 12 月把新概念链接写进共享池，再回测 8 月时看到 12 月概念”的未来函数泄漏。
 */
export function buildPointInTimeConceptRegistry({ conceptRegistry, asOfDate = "" } = {}) {
  const raw = conceptRegistry && typeof conceptRegistry === "object" ? conceptRegistry : {};
  const cleanAsOf = String(asOfDate || "").trim();
  const rawConcepts = raw.concepts && typeof raw.concepts === "object" ? raw.concepts : {};
  const rawLinks = raw.topicConceptLinks && typeof raw.topicConceptLinks === "object" ? raw.topicConceptLinks : {};
  const linkFirstSeen = raw.linkFirstSeen && typeof raw.linkFirstSeen === "object" ? raw.linkFirstSeen : {};

  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanAsOf)) {
    return {
      version: 1,
      updatedAt: raw.updatedAt || null,
      concepts: rawConcepts,
      topicConceptLinks: rawLinks,
      linkFirstSeen,
    };
  }

  const nextLinks = {};
  const keptConceptNames = new Set();
  for (const [rootTitle, conceptNames] of Object.entries(rawLinks)) {
    if (!Array.isArray(conceptNames)) continue;
    const seenMap = linkFirstSeen[rootTitle] && typeof linkFirstSeen[rootTitle] === "object"
      ? linkFirstSeen[rootTitle]
      : {};
    const valid = [];
    for (const cName of conceptNames) {
      const firstSeen = seenMap[cName] || rawConcepts[cName]?.firstSeenDate || "";
      // 若已标注最早可见日期且晚于 asOfDate，则严格隐藏（零未来函数）
      if (firstSeen && firstSeen > cleanAsOf) continue;
      valid.push(cName);
      keptConceptNames.add(cName);
    }
    if (valid.length > 0) {
      nextLinks[rootTitle] = valid;
    }
  }

  const nextConcepts = {};
  for (const [cName, entry] of Object.entries(rawConcepts)) {
    const firstSeen = entry?.firstSeenDate || "";
    if (firstSeen && firstSeen > cleanAsOf && !keptConceptNames.has(cName)) continue;
    if (firstSeen && firstSeen > cleanAsOf) continue;
    nextConcepts[cName] = entry;
  }

  return {
    version: 1,
    updatedAt: raw.updatedAt || null,
    concepts: nextConcepts,
    topicConceptLinks: nextLinks,
    linkFirstSeen,
  };
}

/**
 * 构造绝对纯净的「回测专用永久基准题材库」：
 * - 彻底剥离所有 AI 生命周期成员（含 permanent 与 transient）以及 ai_topic_decisions 中曾由 AI 入库的股票/题材；
 * - 仅保留用户手工永久保留的核心题材与手工股票节点；
 * - 同步清理变空的子分组和根题材，确保每次回测开始前底座绝无任何未来日期残留。
 */
export function buildCleanPermanentBacktestBaseline(
  liveTopics,
  lifecycleStore = { version: 1, members: {} },
  decisionsStore = { decisions: {} },
) {
  const cloned = structuredClone(liveTopics || { version: 1, topics: [] });
  const aiKeys = new Set();
  for (const entry of Object.values(lifecycleStore?.members || {})) {
    if (entry?.code && entry?.rootTopic) {
      aiKeys.add(`${normalizeCode(entry.code)}|${String(entry.rootTopic).trim()}`);
    }
  }
  for (const d of Object.values(decisionsStore?.decisions || {})) {
    if (d?.code && d?.rootTopic) {
      aiKeys.add(`${normalizeCode(d.code)}|${String(d.rootTopic).trim()}`);
    }
  }

  let removedCount = 0;
  let keptStockCount = 0;

  const filterChildren = (children, rootTitle) => {
    const out = [];
    for (const node of children || []) {
      if (!node) continue;
      if (node.node_type === "stock") {
        const code = normalizeCode(node.stock_code);
        if (code && aiKeys.has(`${code}|${rootTitle}`)) {
          removedCount += 1;
          continue;
        }
        keptStockCount += 1;
        out.push(node);
        continue;
      }
      const nextChildren = filterChildren(node.children || [], rootTitle);
      if (nextChildren.length > 0) {
        out.push({ ...node, children: nextChildren });
      }
    }
    return out;
  };

  const nextTopics = [];
  for (const root of cloned.topics || []) {
    if (!root || root.dynamic) continue;
    const title = String(root.title || "").trim();
    if (!title || PIT_EXCLUDED_ROOT_TITLES.has(title)) continue;
    const nextChildren = filterChildren(root.children || [], title);
    if (nextChildren.length > 0) {
      nextTopics.push({ ...root, children: nextChildren });
    }
  }

  cloned.topics = nextTopics;
  return {
    topicsData: cloned,
    removedCount,
    keptRootCount: nextTopics.length,
    keptStockCount,
  };
}

/**
 * 构造「高相关主业池跨月复用 · 纯炒作蹭概念股严格剥离」的 v3 回测基准题材库：
 * - 凡经 determineMembershipKind 判定为 permanent（位于高相关核心股池 highRelCodes 或静态高关联主业匹配根题材）的股票，均跨月永久保留并可复用；
 * - 凡用户手工维护（未出现在 AI 决策/生命周期中且未被显式标记为 transient）的股票，继续保留；
 * - 凡纯炒作/蹭概念（transient）股票一律从基准库剔除，仅在 [signalDate .. signalDate+30] 的内存中临时重放。
 */
export function buildHighRelPermanentBacktestBaseline(
  liveTopics,
  conceptRegistry = {},
  sectorMapData = null,
  { lifecycleStore = { version: 1, members: {} }, decisionsStore = { decisions: {} } } = {},
) {
  const cloned = structuredClone(liveTopics || { version: 1, topics: [] });
  const aiKeys = new Set();
  const explicitTransientKeys = new Set();
  for (const entry of Object.values(lifecycleStore?.members || {})) {
    if (entry?.code && entry?.rootTopic) {
      const k = `${normalizeCode(entry.code)}|${String(entry.rootTopic).trim()}`;
      aiKeys.add(k);
      if (entry.kind === "transient") explicitTransientKeys.add(k);
    }
  }
  for (const d of Object.values(decisionsStore?.decisions || {})) {
    if (d?.code && d?.rootTopic) {
      aiKeys.add(`${normalizeCode(d.code)}|${String(d.rootTopic).trim()}`);
    }
  }

  let removedTransientCount = 0;
  let keptStockCount = 0;

  const filterChildren = (children, rootTitle) => {
    const out = [];
    for (const node of children || []) {
      if (!node) continue;
      if (node.node_type === "stock") {
        const code = normalizeCode(node.stock_code);
        const key = code && rootTitle ? `${code}|${rootTitle}` : "";
        const kind = determineMembershipKind({
          code,
          rootTopic: rootTitle,
          conceptRegistry,
          sectorMapData,
        });
        const keepAsManual = Boolean(key && !aiKeys.has(key) && !explicitTransientKeys.has(key));
        if (kind === "permanent" || keepAsManual) {
          keptStockCount += 1;
          out.push(node);
        } else {
          removedTransientCount += 1;
        }
        continue;
      }
      const nextChildren = filterChildren(node.children || [], rootTitle);
      if (nextChildren.length > 0) {
        out.push({ ...node, children: nextChildren });
      }
    }
    return out;
  };

  const nextTopics = [];
  for (const root of cloned.topics || []) {
    if (!root || root.dynamic) continue;
    const title = String(root.title || "").trim();
    if (!title || PIT_EXCLUDED_ROOT_TITLES.has(title)) continue;
    const nextChildren = filterChildren(root.children || [], title);
    if (nextChildren.length > 0) {
      nextTopics.push({ ...root, children: nextChildren });
    }
  }

  cloned.topics = nextTopics;
  return {
    topicsData: cloned,
    removedTransientCount,
    keptRootCount: nextTopics.length,
    keptStockCount,
  };
}


/**
 * 仅在内存中将「<= asOfDate 实际触发过」的概念链接临时激活到纯净基准概念池之上，绝不回写磁盘。
 */
export function buildEphemeralConceptRegistry(baseConceptPool = {}, activatedConcepts = new Map()) {
  const rawConcepts = baseConceptPool?.concepts && typeof baseConceptPool.concepts === "object"
    ? baseConceptPool.concepts
    : {};
  const baseLinks = baseConceptPool?.topicConceptLinks && typeof baseConceptPool.topicConceptLinks === "object"
    ? baseConceptPool.topicConceptLinks
    : {};

  const nextLinks = {};
  const activeConceptNames = new Set();

  for (const [rootTitle, cList] of Object.entries(baseLinks)) {
    if (!Array.isArray(cList) || !cList.length) continue;
    nextLinks[rootTitle] = [...cList];
    for (const cName of cList) activeConceptNames.add(cName);
  }

  const normKey = (s) => String(s || "").trim().replace(/(?:概念|行业|板块)$/g, "").replace(/[\s/()（）·\-—]/g, "").toLowerCase();
  const normToCanonical = new Map();
  for (const k of Object.keys(rawConcepts)) {
    const nk = normKey(k);
    if (nk && !normToCanonical.has(nk)) normToCanonical.set(nk, k);
  }
  if (activatedConcepts instanceof Map) {
    for (const [rootTitle, cSet] of activatedConcepts.entries()) {
      if (!cSet || !cSet.size) continue;
      for (const rawName of cSet) {
        const matchedName = rawConcepts[rawName] ? rawName : (normToCanonical.get(normKey(rawName)) || null);
        if (!matchedName || !rawConcepts[matchedName]) continue;
        if (!isConceptLinkAllowed(rootTitle, matchedName)) continue;
        if (!nextLinks[rootTitle]) nextLinks[rootTitle] = [];
        if (!nextLinks[rootTitle].includes(matchedName)) nextLinks[rootTitle].push(matchedName);
        activeConceptNames.add(matchedName);
      }
    }
  }

  const nextConcepts = {};
  for (const cName of activeConceptNames) {
    if (rawConcepts[cName]) nextConcepts[cName] = rawConcepts[cName];
  }

  return {
    version: 1,
    updatedAt: baseConceptPool?.updatedAt || null,
    concepts: nextConcepts,
    topicConceptLinks: nextLinks,
    linkFirstSeen: baseConceptPool?.linkFirstSeen || {},
  };
}
