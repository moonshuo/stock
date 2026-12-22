// View preferences contain identifiers only. Never change the persisted tree
// (or mark an archived trading day as edited) for a display-only operation.
export function pathTo(root, id) {
  if (!root || !id) return [];
  const path = [];
  function visit(n) {
    path.push(n);
    if (n.id === id || n.children.some(visit)) return true;
    path.pop();
    return false;
  }
  return visit(root) ? path : [];
}

export function depthOf(n) {
  return n.children.reduce((depth, child) => Math.max(depth, 1 + depthOf(child)), 0);
}

export function foldTo(root, depth, folds = {}) {
  const next = { ...folds };
  function walk(n, level) {
    if (!n.children.length) return;
    next[n.id] = level >= depth;
    n.children.forEach((child) => walk(child, level + 1));
  }
  walk(root, 0);
  return next;
}

export function withFolds(n, folds) {
  return {
    ...n,
    collapsed: folds[n.id] ?? n.collapsed,
    children: n.children.map((child) => withFolds(child, folds)),
  };
}

export function stockCounts(root) {
  const counts = new Map();
  function count(n) {
    const total = n.children.reduce((v, c) => v + count(c), n.stock_code ? 1 : 0);
    counts.set(n.id, total);
    return total;
  }
  count(root);
  return counts;
}
