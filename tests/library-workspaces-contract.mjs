import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const page = readFileSync(new URL("../app/page.js", import.meta.url), "utf8");
const nav = page.match(/<nav aria-label="工作区">([\s\S]*?)<\/nav>/)?.[1];
assert.ok(nav);
for (const label of ["产业分类", "自定义题材库", "每日选股"]) assert.ok(nav.includes(label));
assert.doesNotMatch(page, /AgentWorkspace|setAgentOpen|WatchlistPanel|NotesPanel|SectorLimitLadder/);
assert.doesNotMatch(page, /["'](?:notes|ladder|watchlist)["']|\/api\/(?:watchlist|notes|agent|sector-limit-ladder)/);
for (const route of ["watchlist", "watchlist-similarity", "notes", "sector-limit-ladder", "agent/chat", "agent/preview"]) {
  assert.equal(existsSync(new URL(`../app/api/${route}/route.js`, import.meta.url)), false, route);
}
assert.ok(existsSync(new URL("../app/api/custom-topics/route.js", import.meta.url)));
assert.ok(existsSync(new URL("../app/api/stock-picker/review/route.js", import.meta.url)));
console.log("library workspaces contract passed");
