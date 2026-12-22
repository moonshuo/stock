import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  createNode,
  validateTopics,
  locate,
  duplicate,
  move,
  matches,
  stockSuggestions,
  layout,
} from "../app/lib/topicTree.js";

const tree = (title, ...children) => ({ ...createNode(title), children });
const backup = (...topics) => ({ version: 1, topics });
test("real universe: NFKC name, code and partial search preserve leading zeros", () => {
  const stocks = JSON.parse(readFileSync("data/stock_sector_map.json")).stocks;
  for (const [q, code] of [
    ["粤宏远A", "000573"],
    ["603080", "603080"],
    ["新疆火", "603080"],
    ["浙江荣泰", "603119"],
    ["双环传动", "002472"],
    ["福莱新材", "605488"],
    ["鹿山新材", "603051"],
  ]) {
    assert.equal(matches(stocks, q)[0].code, code);
  }
  assert.deepEqual(matches(stocks, " "), []);
});
test("moving a subtree retains notes, order, and prevents cycles", () => {
  const a = tree("a", tree("leaf")),
    b = tree("b"),
    c = tree("c"),
    root = tree("root", a, b, c);
  a.notes.push({ id: "note", date: "2026-10-02", text: "a\nb" });
  assert.equal(move(root, a.id, a.children[0].id, "inside"), false);
  assert.equal(move(root, root.id, c.id, "inside"), false);
  assert.equal(move(root, b.id, root.id, "before"), false);
  assert.ok(move(root, a.id, b.id, "after"));
  assert.deepEqual(root.children, [b, a, c]);
  assert.ok(move(root, c.id, b.id, "before"));
  assert.deepEqual(root.children, [c, b, a]);
  b.collapsed = true;
  assert.ok(move(root, a.id, b.id, "inside"));
  assert.equal(b.collapsed, false);
  assert.equal(locate(root, a.id).parent, b);
  const copy = duplicate(b);
  copy.children[0].notes[0].text = "changed";
  assert.equal(a.notes[0].text, "a\nb");
  validateTopics(backup(root, copy));
});
test("JSON round trip rejects duplicate IDs, malformed stocks and unsafe styles", () => {
  const s = createNode("粤宏远Ａ", "stock", "000573");
  const data = backup(tree("root", s, duplicate(s)));
  assert.deepEqual(validateTopics(JSON.parse(JSON.stringify(data))), data);
  assert.throws(() => validateTopics(backup(s, s)));
  assert.throws(() => validateTopics(backup({ ...s, stock_code: 573 })));
  assert.throws(() => validateTopics(backup({ ...s, style: { background: "url(example)" } })));
  assert.throws(() => validateTopics({ version: 1, topics: [null] }));
  validateTopics(backup());
});
test("variable heights and collapsed branches occupy disjoint bounding boxes", () => {
  const root = tree("root", tree("a", tree("deep", tree("1"), tree("2"))), tree("b", tree("3")), tree("c"));
  const measure = (n) => ({ w: n.title.length * 55, h: n.title === "b" ? 240 : 70 });
  const { nodes, edges } = layout(root, measure);
  assert.equal(edges.length, 7);
  for (const a of nodes)
    for (const b of nodes)
      if (a !== b) {
        assert.ok(
          a.x + measure(a.n).w <= b.x ||
            b.x + measure(b.n).w <= a.x ||
            a.y + measure(a.n).h <= b.y ||
            b.y + measure(b.n).h <= a.y,
        );
      }
  root.children[0].collapsed = true;
  assert.equal(layout(root, measure).nodes.length, 5);
});

test("file persistence survives reload and rejects stale writes and corrupt imports", async () => {
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const original = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "topic-api-"));
  try {
    process.chdir(dir);
    const { GET, POST } = await import("../app/api/custom-topics/route.js?isolated");
    const post = (data) =>
      POST(new Request("http://localhost/api/custom-topics", { method: "POST", body: JSON.stringify(data) }));
    const initial = await GET().json();
    const first = { ...backup(tree("a")), base: initial.revision, revision: "one" };
    assert.equal((await post(first)).status, 200);
    const second = { ...backup(tree("b")), base: "one", revision: "two" };
    assert.equal((await post(second)).status, 200);
    assert.equal((await post(second)).status, 200);
    assert.equal((await post({ ...first, revision: "three" })).status, 409);
    assert.equal((await post({ ...second, topics: [null] })).status, 400);
    const fresh = await import("../app/api/custom-topics/route.js?restart");
    assert.deepEqual((await fresh.GET().json()).topics, second.topics);
    const file = join(dir, "data/custom_topics.json");
    assert.deepEqual(JSON.parse(readFileSync(file + ".backup")).topics, first.topics);
    writeFileSync(file, "broken");
    assert.equal((await post(first)).status, 500);
    assert.equal(readFileSync(file, "utf8"), "broken");
  } finally {
    process.chdir(original);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only an unambiguous full name or code automatically links a stock", () => {
  const stocks = [
    { code: "000573", name: "粤宏远Ａ" },
    { code: "603080", name: "新疆火炬" },
  ];
  assert.equal(stockSuggestions(stocks, "粤宏远a").exact, stocks[0]);
  assert.equal(stockSuggestions(stocks, "０００５７３").exact, stocks[0]);
  assert.equal(stockSuggestions(stocks, " 新疆火炬 ").exact, stocks[1]);
  assert.equal(stockSuggestions(stocks, "603080").exact, stocks[1]);
  for (const input of ["", "demo", "新疆火", "00057"]) {
    assert.equal(stockSuggestions(stocks, input).exact, null);
  }
  const ambiguous = [...stocks, { code: "000001", name: "粤宏远A" }];
  assert.equal(stockSuggestions(ambiguous, "粤宏远A").exact, null);
  assert.equal(stockSuggestions(ambiguous, "粤宏远A").results.length, 2);
});
