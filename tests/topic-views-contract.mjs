import test from "node:test";
import assert from "node:assert/strict";
import { createNode, move } from "../app/lib/topicTree.js";
import { enableDaily, project, serialize } from "../app/lib/topicSnapshots.js";
import { depthOf, foldTo, withFolds, pathTo, stockCounts } from "../app/lib/topicViews.js";

test("view folds and breadcrumbs are independent of stored snapshots", () => {
  const root = createNode("主题"),
    a = createNode("动态"),
    b = createNode("分类"),
    c = createNode("股票", "stock", "000001");
  root.children.push(a);
  a.children.push(b);
  b.children.push(c);
  enableDaily(a, "2025-08-28", "daily");
  const saved = serialize(root),
    before = structuredClone(saved);
  const tree = project(saved, {}, "2025-08-28");
  assert.equal(depthOf(tree), 3);
  assert.deepEqual(
    pathTo(tree, c.id).map((n) => n.id),
    [root.id, a.id, b.id, c.id],
  );
  assert.deepEqual(pathTo(tree, "missing"), []);
  for (const depth of [0, 1, 2, 3, Infinity]) {
    const view = withFolds(tree, foldTo(tree, depth));
    assert.deepEqual(
      pathTo(view, c.id)
        .slice(0, -1)
        .map((n) => n.collapsed),
      [0, 1, 2].map((i) => i >= depth),
    );
    assert.equal(stockCounts(view).get(root.id), 1);
  }
  assert.deepEqual(saved, before);
  assert.deepEqual(tree, project(saved, {}, "2025-08-28"));
});
test("moves across groups preserve node identity and update recursive counts", () => {
  const root = createNode("主题"),
    group = createNode("空组"),
    stock = createNode("股票", "stock", "000001");
  root.children.push(stock, group);
  assert.equal(stockCounts(root).get(group.id), 0);
  assert.ok(move(root, stock.id, group.id, "inside"));
  assert.equal(group.children[0], stock);
  assert.equal(stockCounts(root).get(group.id), 1);
  assert.equal(stockCounts(root).get(root.id), 1);
  assert.equal(move(root, group.id, stock.id, "inside"), false);
});
