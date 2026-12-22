import assert from "node:assert/strict";
import { createPkce } from "../lib/agent-auth.js";
import { assertLocalAgentRequest } from "../lib/agent-request.js";

const pkce = createPkce();
assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/);
assert.match(pkce.challenge, /^[A-Za-z0-9_-]{43}$/);
assert.notEqual(pkce.verifier, createPkce().verifier, "每次授权必须生成新的 PKCE verifier");

const localRequest = new Request("http://127.0.0.1:3000/api/stock-picker/review", {
  method: "POST",
  headers: { origin: "http://127.0.0.1:3000", "content-type": "application/json", "sec-fetch-site": "same-origin" },
});
assert.doesNotThrow(() => assertLocalAgentRequest(localRequest, { json: true }));
assert.throws(() => assertLocalAgentRequest(new Request("http://127.0.0.1:3000/api/stock-picker/review", {
  method: "POST",
  headers: { origin: "https://malicious.example", "content-type": "text/plain", "sec-fetch-site": "cross-site" },
}), { json: true }), /跨站/, "本机 Agent 必须拒绝来自其他网页的调用");

console.log("shared local request and authorization contract passed");
