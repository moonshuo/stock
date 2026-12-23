import assert from "node:assert/strict";
import {createNode, duplicate, topicId} from "../app/lib/topicTree.js";
import {topicShortcuts} from "../app/lib/topicShortcuts.js";
import {riskSummary} from "../lib/riskSummary.js";
import {loadMainlineHistory} from "../lib/mainline.js";

const original=Object.getOwnPropertyDescriptor(globalThis,"crypto");
Object.defineProperty(globalThis,"crypto",{value:{getRandomValues:crypto.getRandomValues.bind(crypto)},configurable:true});
try {
  const shortcuts=topicShortcuts({platform:"Win32"});
  const ids=new Set();
  for(const [key,action] of [["Enter","sibling"],["Tab","child"]]) {
    assert.equal(shortcuts.resolve({key}),action);
    const n=createNode("test");
    ids.add(n.id);ids.add(duplicate(n).id);ids.add(topicId());
  }
  assert.equal(ids.size,6);
  for(const id of ids) assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
} finally { Object.defineProperty(globalThis,"crypto",original); }
const row={updated_at:new Date().toISOString(),events:[{risk_level:1},{risk_level:3}]};
assert.equal(riskSummary(row).level,3);
assert.equal(riskSummary({...row,error:"network"}).level,-1);
assert.equal(riskSummary(row,Date.now()+37*3600000).level,-1);
assert.equal(riskSummary(null).level,-1);
row.events[1].case_status="已结束";
assert.equal(riskSummary(row).level,1);
row.events[0].case_status="已结束";
assert.equal(riskSummary(row).level,0);
await assert.rejects(loadMainlineHistory("2026-12-23",async date=>date==="2026-12-11"?{error:"行情缺失"}:{date}),/2026-12-11.*行情缺失/);
console.log("risk, HTTP UUID, shortcuts and history tests passed");
