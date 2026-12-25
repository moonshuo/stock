export function topicId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const hex = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join("-");
}

// Each root doubles as the topic. Array position and nesting encode order and parent.
export function createNode(title, node_type = "text", stock_code = null) {
  const now = new Date().toISOString();
  return {
    id: topicId(),
    title,
    node_type,
    stock_code,
    notes: [],
    children: [],
    style: {},
    collapsed: false,
    created_at: now,
    updated_at: now,
  };
}

export function validateTopics(data, tradingDays) {
  const ids = new Set();
  function check(ok) {
    if (!ok) throw new Error("题材数据格式错误或 ID 重复");
  }
  check(data?.version === 1 && Array.isArray(data.topics));
  function unique(id) {
    check(typeof id === "string" && id && !ids.has(id));
    ids.add(id);
  }
  function visit(n) {
    check(
      n && typeof n.title === "string" && n.title.trim() && ["text", "stock", "note"].includes(n.node_type),
    );
    unique(n.id);
    check(
      n.node_type === "stock"
        ? typeof n.stock_code === "string" && /^\d{6}$/.test(n.stock_code)
        : n.stock_code === null,
    );
    check(Array.isArray(n.notes) && Array.isArray(n.children) && typeof n.collapsed === "boolean");
    check(typeof n.created_at === "string" && typeof n.updated_at === "string");
    check(n.style && typeof n.style === "object" && !Array.isArray(n.style));
    for (const [key, value] of Object.entries(n.style)) {
      check(
        ["bold", "italic"].includes(key)
          ? typeof value === "boolean"
          : ["color", "background"].includes(key) &&
              typeof value === "string" &&
              /^#[a-f\d]{6}$/i.test(value),
      );
    }
    for (const note of n.notes) {
      check(
        note &&
          typeof note.text === "string" &&
          typeof note.date === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(note.date),
      );
      unique(note.id);
    }
    if (n.memberSince !== undefined) {
      check(n.memberSince && typeof n.memberSince === "object" && !Array.isArray(n.memberSince));
      for (const [code, date] of Object.entries(n.memberSince)) {
        check(/^\d{6}$/.test(code) && typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date));
      }
    }
    if (n.dynamic !== undefined) {
      const d = n.dynamic;
      check(d && ["daily", "ladder"].includes(d.template) && !n.children.length &&
        d.snapshots && typeof d.snapshots === "object" && !Array.isArray(d.snapshots));
      for (const [date, snap] of Object.entries(d.snapshots)) {
        if (tradingDays && !tradingDays.has(date)) throw Error(date + " 不是可用交易日");
        const day = new Date(date + "T00:00:00Z");
        check(Number.isFinite(day.getTime()) && day.toISOString().slice(0,10) === date && day.getUTCDay() % 6);
        check(snap && Array.isArray(snap.children) && typeof snap.created_at === "string" &&
          typeof snap.updated_at === "string" && (!snap.excluded || (Array.isArray(snap.excluded) &&
            snap.excluded.every(c => /^\d{6}$/.test(c)))));
        check(snap.confirmed === undefined || typeof snap.confirmed === "boolean");
        check(snap.archived_at === undefined || typeof snap.archived_at === "string");
        snap.children.forEach(visit);
      }
    }
    if (n.level !== undefined) check((Number.isSafeInteger(n.level) && n.level > 0) ||
      ["broken", "open", "return", "pending"].includes(n.level));
    n.children.forEach(visit);
  }
  data.topics.forEach(visit);
  return data;
}

export function locate(node, id, parent = null) {
  if (node.id === id) return { node, parent };
  for (const child of node.children) {
    const result = locate(child, id, node);
    if (result) return result;
  }
}

export function duplicate(node) {
  return {
    ...node,
    ...createNode(node.title, node.node_type, node.stock_code),
    collapsed: node.collapsed,
    style: { ...node.style },
    notes: node.notes.map((note) => ({ ...note, id: topicId() })),
    children: node.children.map(duplicate),
    ...(node.memberSince && { memberSince: { ...node.memberSince } }),
    ...(node.dynamic && { dynamic: {
      template: node.dynamic.template,
      snapshots: Object.fromEntries(Object.entries(node.dynamic.snapshots).map(([day, snap]) =>
        [day, { ...structuredClone(snap), children: snap.children.map(duplicate) }])),
    } }),
  };
}

export function move(root, from, to, position) {
  const source = locate(root, from);
  const target = locate(root, to);
  if (!source?.parent || !target || locate(source.node, to)) return false;
  const dest = position === "inside" ? target.node : target.parent;
  if (!dest) return false;
  const siblings = source.parent.children;
  siblings.splice(siblings.indexOf(source.node), 1);
  const index =
    position === "inside"
      ? dest.children.length
      : dest.children.indexOf(target.node) + Number(position === "after");
  dest.children.splice(index, 0, source.node);
  dest.collapsed = false;
  dest.updated_at = source.node.updated_at = source.parent.updated_at = new Date().toISOString();
  return true;
}

const normalizeStock = (s) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();

export function stockSuggestions(stocks, input) {
  const q = normalizeStock(input);
  const exact = [], partial = [];
  if (q) {
    for (const stock of stocks) {
      const name = normalizeStock(stock.name);
      if (stock.code === q || name === q) exact.push(stock);
      else if (partial.length < 8 && (stock.code.includes(q) || name.includes(q))) partial.push(stock);
    }
  }
  return { exact: exact.length === 1 ? exact[0] : null, results: exact.concat(partial).slice(0, 8) };
}

export function matches(stocks, input) {
  return stockSuggestions(stocks, input).results;
}

// Allocate the entire visible subtree height before positioning siblings.
export function layout(root, measure) {
  const nodes = [],
    edges = [];
  let width = 0;
  function size(n) {
    const children = n.collapsed ? [] : n.children.map(size);
    const { w, h } = measure(n);
    return {
      n,
      w,
      h,
      children,
      span: Math.max(
        h,
        children.reduce((sum, c, i) => sum + c.span + (i ? 22 : 0), 0),
      ),
    };
  }
  function place(box, x, y, branch) {
    const { n, w, h, children, span } = box;
    const mid = y + span / 2;
    width = Math.max(width, x + w);
    nodes.push({ n, x, y: mid - h / 2, branch });
    let top = y + (span - children.reduce((s, c, i) => s + c.span + (i ? 22 : 0), 0)) / 2;
    children.forEach((child, i) => {
      const color = branch ?? i;
      const a = x + w,
        b = a + 102,
        end = top + child.span / 2;
      edges.push({
        id: child.n.id,
        branch: color,
        d: `M${a} ${mid} C${a + 67} ${mid} ${b - 48} ${end} ${b} ${end}`,
      });
      place(child, b, top, color);
      top += child.span + 22;
    });
  }
  const tree = size(root);
  place(tree, 0, 0, null);
  return { nodes, edges, width, height: tree.span };
}

export function stockPool(root) {
  const stocks = new Map(), groups = [];
  function visit(node, path, writable) {
    if (node.stock_code) {
      const row = stocks.get(node.stock_code) || { node, paths: [] };
      row.paths.push(path.join(" / "));
      stocks.set(node.stock_code, row);
    }
    const next = [...path, node.title];
    const editable = writable && !node.stock_code && node.node_type !== "note" &&
      (!node.dynamic || (node.day && node.dynamic.template !== "ladder"));
    if (editable) groups.push({ node, path: next.join(" / ") });
    node.children.forEach(child => visit(child, next, editable));
  }
  visit(root, [], true);
  return { stocks, groups };
}
