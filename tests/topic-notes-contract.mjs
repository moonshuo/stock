import test from "node:test";
import assert from "node:assert/strict";
import { createNode, validateTopics } from "../app/lib/topicTree.js";
import { project, serialize } from "../app/lib/topicSnapshots.js";
import { addTopics, collectNotes, resolveSource } from "../app/lib/topicNotes.js";

test("only unique titles match automatically; explicit links survive renaming and stay in one snapshot", () => {
  const source = createNode("行业"), branch = createNode("行业"), root = createNode("计划");
  assert.equal(resolveSource(branch, [source]), source);
  assert.equal(resolveSource(branch, [source, createNode("行业")]), undefined);
  const day = "2026-12-22", prior = "2026-12-21";
  const snap = children => ({ children, created_at: root.created_at, updated_at: root.updated_at });
  root.dynamic = { template: "daily", snapshots: { [prior]: snap([createNode("昨日")]), [day]: snap([branch]) } };
  const view = project(root, {}, day);
  view.children[0].noteTopicId = source.id;
  source.title = "改名";
  const saved = serialize(view, root, day);
  validateTopics({ version: 1, topics: [saved, source] });
  assert.deepEqual(saved.dynamic.snapshots[prior], root.dynamic.snapshots[prior]);
  const link = project(saved, {}, day).children[0];
  assert.equal(resolveSource(link, [source]), source);
  assert.equal(resolveSource(link, [createNode("行业")]), undefined);
  assert.equal(resolveSource({ ...link, noteTopicId: "" }, [source]), undefined);
});

test("related notes exclude future notes and backdated notes from future snapshots", () => {
  const source = createNode("行业"), child = createNode("分支");
  source.notes = [{ date: "2026-12-21", text: "早" }, { date: "2026-12-23", text: "晚" }];
  child.notes = [{ date: "2026-12-22", text: "当天" }];
  source.dynamic = { snapshots: {
    "2026-12-22": { children: [child] },
    "2026-12-23": { children: [child] },
  }};
  assert.deepEqual(collectNotes(source, "2026-12-22").map(n => n.text), ["当天", "早"]);
});

test("batch selection binds existing branches and adds independent daily nodes by ID", () => {
  const root = createNode("计划"), a = createNode("甲"), b = createNode("乙");
  const existing = createNode("甲");
  existing.children.push(createNode("观察股"));
  root.dynamic = { template: "daily", snapshots: {} };
  const day = "2026-12-22";
  const view = project(root, {}, day);
  view.children.push(existing);
  b.children.push(createNode("原始分支"));
  b.notes.push({ id: "first", date: day, text: "当日复盘" },
    { id: "later", date: "2026-12-23", text: "次日复盘" });
  addTopics(view, [a,b], [a.id,b.id,b.id,root.id]);
  addTopics(view, [a,b], [b.id]);
  const saved = serialize(view, root, day);
  validateTopics({ version: 1, topics: [saved,a,b] });
  const nodes = project(saved, {}, day).children;
  assert.deepEqual(nodes.map(n => n.noteTopicId), [a.id,b.id]);
  assert.equal(nodes[0].children[0].title, "观察股");
  assert.equal(nodes[1].children.length, 0);
  assert.equal(project(saved, {}, "2026-12-23").children.length, 0);
  b.title = "改名";
  assert.equal(resolveSource(nodes[1], [a,b]), b);
  assert.deepEqual(collectNotes(resolveSource(nodes[1], [a,b]), day).map(n => n.text), ["当日复盘"]);
});
