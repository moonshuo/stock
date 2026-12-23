import { createNode, duplicate, move } from "./topicTree.js";

const names = { broken: "断板", open: "炸板", return: "反包", pending: "待确认" };
const levels = [1, 2, 3, 4, 5, ...Object.keys(names)];
export const levelName = (k) => names[k] || (k <= 10 ? " 首二三四五六七八九十"[k] : k) + "板";

export function emptyLevel(n) {
  return n.level != null && !n.children.length && !n.notes.length && !n.stock_code && !n.dynamic;
}

// Filter only the canvas. Editing, clipboard and persistence use the complete tree.
export function canvasTree(node, revealId) {
  if (!node.children.length) return node;
  const hide = node.dynamic?.template === "ladder" && node.id !== revealId;
  const children = hide ? node.children.filter((child) => !emptyLevel(child)) : node.children;
  return { ...node, children: children.map((child) => canvasTree(child, revealId)) };
}

export function category(node, level) {
  let group = node.children.find((n) => n.level === level);
  if (!group) {
    group = { ...createNode(levelName(level)), level };
    const index = node.children.findIndex(
      (n) => typeof level === "number" && n.level && (typeof n.level !== "number" || n.level > level),
    );
    node.children.splice(index < 0 ? node.children.length : index, 0, group);
  }
  return group;
}

export function addTemplate(node) {
  for (const k of levels) {
    const existing = node.children.find((n) => !n.level && !n.stock_code && n.title === levelName(k));
    if (existing && !node.children.some((n) => n.level === k)) existing.level = k;
    category(node, k);
  }
}

export function enableDaily(node, day, template) {
  node.dynamic = { template, snapshots: {} };
  node.day = day;
  node.collapsed = false;
  if (template === "ladder") addTemplate(node);
  node.newSnapshot = true;
}

// Dates are view state. A projected node exposes just one day's children to the editor.
// The serialized tree has a single authoritative copy of every subtree.
export function project(node, dates, latest) {
  let children = node.children;
  // The visible fields must not alias the stored snapshot: a note/style edit
  // must be detectable when comparing manual changes against the last sync.
  const view = { ...node, notes: node.notes.map((note) => ({ ...note })), style: { ...node.style } };
  if (node.dynamic) {
    view.dynamic = { ...node.dynamic, snapshots: { ...node.dynamic.snapshots } };
    view.day = dates[node.id] || latest || Object.keys(node.dynamic.snapshots).sort().at(-1);
    children = node.dynamic.snapshots[view.day]?.children || [];
  }
  view.children = children.map((n) => project(n, dates, latest));
  return view;
}

function stocks(children) {
  const found = [];
  function walk(n, parent) {
    if (n.stock_code) found.push({ n, parent });
    if (!n.dynamic) n.children.forEach((c) => walk(c, n));
  }
  children.forEach((n) => walk(n, null));
  return found;
}

function preserveManual(old, children) {
  const current = new Map(stocks(children).map((item) => [item.n.id, item]));
  const excluded = new Set(old.excluded);
  const prior = stocks(old.children);
  for (const { n, parent } of prior) {
    const item = current.get(n.id);
    if (!item || item.n.stock_code !== n.stock_code) excluded.add(n.stock_code);
    if (item && (item.parent?.id !== parent?.id || JSON.stringify(item.n) !== JSON.stringify(n))) {
      delete item.n.synced;
      delete item.n.inherited;
    }
  }
  // A pasted or dragged-in node is a manual addition, even if copied from a feed.
  const existing = new Set(prior.map(({ n }) => n.id));
  for (const { n } of current.values()) {
    if (!existing.has(n.id)) {
      delete n.synced;
      delete n.inherited;
    }
  }
  return [...excluded];
}

// Membership belongs to the topic, not to a particular day's ladder. Read
// older files before applying edits so deleting the last occurrence is safe.
function collectMembers(node, since, day) {
  if (node.stock_code && day && (!since[node.stock_code] || day < since[node.stock_code]))
    since[node.stock_code] = day;
  if (node.dynamic) {
    for (const [date, snapshot] of Object.entries(node.dynamic.snapshots)) {
      const effective = day && date < day ? day : date;
      for (const child of snapshot.children) collectMembers(child, since, effective);
    }
  } else {
    for (const child of node.children) collectMembers(child, since, day);
  }
}

export function serialize(node, previous, latest) {
  const saved = pack(node);
  const since = { ...saved.memberSince };
  for (const topic of [previous, saved]) {
    if (!topic) continue;
    collectMembers(topic, since);
    // Ordinary branches have no snapshot date.
    if (latest)
      for (const { n } of stocks([topic])) {
        if (!since[n.stock_code] || latest < since[n.stock_code]) since[n.stock_code] = latest;
      }
  }
  if (Object.keys(since).length) saved.memberSince = since;
  return saved;
}

function pack(node) {
  const { day, newSnapshot, syncResult, ...saved } = node;
  const children = node.children.map(pack);
  if (!node.dynamic) return { ...saved, children };
  const snapshots = { ...node.dynamic.snapshots };
  const old = snapshots[day];
  if (
    day &&
    (newSnapshot || syncResult || JSON.stringify(children) !== JSON.stringify(old?.children || []))
  ) {
    const now = syncResult?.synced_at || (newSnapshot ? node.updated_at : null) || new Date().toISOString();
    const base = newSnapshot ? null : old;
    const snap = { ...base, children, created_at: base?.created_at || now, updated_at: now };
    delete snap.archived_at;
    if (syncResult) Object.assign(snap, syncResult);
    else if (base && node.dynamic.template === "ladder") snap.excluded = preserveManual(base, children);
    snapshots[day] = snap;
  }
  return { ...saved, children: [], dynamic: { ...node.dynamic, snapshots } };
}

export function dailyParent(node, id, owner = null) {
  if (node.dynamic) owner = node;
  if (node.id === id) return owner;
  for (const child of node.children) {
    const match = dailyParent(child, id, owner);
    if (match) return match;
  }
}

export function startDay(node, previous, mode, dates, latest) {
  const source = node.dynamic.snapshots[previous];
  if (mode === "inherit" && !source) throw Error("上一交易日没有快照");
  node.children = mode === "inherit" ? source.children.map((n) => project(duplicate(n), dates, latest)) : [];
  node.newSnapshot = true;
  node.collapsed = false;
  if (node.dynamic.template !== "ladder") return;
  if (mode !== "inherit") return;
  const pending = category(node, "pending");
  pending.collapsed = false;
  for (const { n, parent } of stocks(node.children)) {
    delete n.synced;
    n.inherited = true;
    n.previousLevel = typeof parent?.level === "number" ? parent.level : 0;
    if (parent?.id !== pending.id) move(node, n.id, pending.id, "inside");
  }
}

function counts(snap) {
  const up = new Map(),
    broken = new Set(),
    open = new Set();
  for (const group of snap.children) {
    for (const { n } of stocks(group.dynamic ? [] : group.children)) {
      const code = n.stock_code;
      if (typeof group.level === "number") up.set(code, Math.max(up.get(code) || 0, group.level));
      if (group.level === "broken") broken.add(code);
      if (group.level === "open") open.add(code);
    }
  }
  return { up, broken: broken.size, open: open.size };
}

export function stats(snap, previous) {
  if (!snap) return null;
  const { up, broken, open } = counts(snap);
  const prior = previous && counts(previous).up;
  const first = [...up.values()].filter((v) => v === 1).length;
  const promoted = prior && [...prior].filter(([code, height]) => up.get(code) === height + 1).length;
  return {
    total: up.size,
    first,
    multi: up.size - first,
    highest: Math.max(0, ...up.values()),
    rate: prior?.size ? +((100 * promoted) / prior.size).toFixed(1) : null,
    broken,
    open,
    delta: prior ? up.size - prior.size : null,
  };
}

export function advance(node, id, target) {
  const group = category(node, target);
  return move(node, id, group.id, "inside");
}

export function associatedCodes(root, owner) {
  const since = { ...root.memberSince };
  collectMembers(root, since);
  const codes = new Set(Object.keys(since).filter((code) => since[code] <= owner.day));
  // Keep the original manual lookup for stocks in undated branches.
  for (const { n } of stocks([root])) codes.add(n.stock_code);
  return [...codes];
}

export function syncLadder(node, result) {
  if (node.day !== result.date) throw Error("行情日期与快照不一致");
  const old = node.dynamic.snapshots[node.day];
  const skip = new Set([...(old?.excluded || []), ...(result.unavailable || [])]);
  const auto = new Map();
  for (const { n, parent } of stocks(node.children)) {
    if ((n.synced && parent) || (parent?.level === "pending" && n.inherited)) {
      if (!auto.has(n.stock_code)) auto.set(n.stock_code, []);
      auto.get(n.stock_code).push({ n, parent });
    } else skip.add(n.stock_code);
  }
  const matches = new Map(result.rows.map((row) => [row.code, row]));
  for (const [code, items] of auto) {
    if (skip.has(code) || matches.has(code)) continue;
    for (const { n, parent } of items) parent.children.splice(parent.children.indexOf(n), 1);
  }
  for (const { code, name, count } of result.rows) {
    if (skip.has(code)) continue;
    const group = category(node, count);
    const items = auto.get(code);
    if (!items) group.children.push({ ...createNode(name || code, "stock", code), synced: true });
    else
      for (const { n, parent } of items) {
        n.synced = true;
        if (group !== parent) move(node, n.id, group.id, "inside");
      }
  }
  node.syncResult = { confirmed: result.confirmed, synced_at: new Date().toISOString() };
}

// Only refresh live ladders. Never write into a historical or archived view.
export function liveLadders(root, latest) {
  const ids = [];
  function walk(n) {
    if (n.dynamic && n.day !== latest) return;
    const snap = n.dynamic?.snapshots[latest];
    if (snap?.archived_at) return;
    if (n.dynamic?.template === "ladder") ids.push(n.id);
    n.children.forEach(walk);
  }
  walk(root);
  return ids;
}

export function refreshLadder(node, result) {
  const before = JSON.stringify(node.children);
  const snap = node.dynamic.snapshots[node.day];
  if (snap?.archived_at) return false;
  if (!snap && !result.rows.length) return false;
  if (!snap) addTemplate(node);
  syncLadder(node, result);
  if (before === JSON.stringify(node.children) && (!snap?.synced_at || snap.confirmed === result.confirmed)) {
    delete node.syncResult;
    return false;
  }
  node.updated_at = node.syncResult.synced_at;
  return true;
}
