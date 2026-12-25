import test from "node:test";
import assert from "node:assert/strict";
import { stockPool, createNode, move } from "../app/lib/topicTree.js";
import { mergeAmounts } from "../lib/auction-archive.js";
import { auctions } from "../lib/topic-quotes.js";

test("pool includes folded descendants, preserves paths and notes after sibling reorder", () => {
  const root = createNode("主题"), a = createNode("A"), b = createNode("B");
  root.children.push(a,b);
  a.collapsed = true;
  b.notes.push({text:"原笔记"});
  for(const n of [a,b]) n.children.push(createNode("股票","stock","000001"));
  assert.ok(move(root,b.id,a.id,"before"));
  const pool = stockPool(root);
  assert.equal(pool.stocks.size,1);
  assert.deepEqual(pool.stocks.get("000001").paths,["主题 / B","主题 / A"]);
  assert.equal(root.children[0].notes[0].text,"原笔记");
  assert.ok(move(root,b.id,a.id,"after"));
  assert.deepEqual(root.children,[a,b]);
});
test("archive ignores invalid amounts and keeps confirmed records; no fetch on covered dates",async t=>{
  const values=mergeAmounts({"000001":123},{"000001":45,"600001":0,"000002":NaN,"000003":-1,"000004":88});
  assert.deepEqual(values,{"000001":123,"000004":88});
  const fetch=t.mock.method(globalThis,"fetch",()=>{throw Error("unexpected request")});
  await auctions(["000004"],["2026-12-10"],["2026-12-10"],{"2026-12-10":values});
  assert.equal(fetch.mock.callCount(),0);
});
test("all codes in the current market are eligible",async()=>{
  const {readJSON}=await import("../lib/topic-quotes.js");
  const {validCode}=await import("../lib/auction-archive.js");
  const {stocks}=await readJSON("data/stock_sector_map.json");
  assert.deepEqual(stocks.filter(s=>!validCode(s.code)),[]);
});
