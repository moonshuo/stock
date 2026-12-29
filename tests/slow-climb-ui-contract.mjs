import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";

await access(new URL("../app/api/slow-climb/route.js", import.meta.url));
await access(new URL("../app/components/SlowClimbPanel.js", import.meta.url));
await access(new URL("../slow_climb/config.py", import.meta.url));
await access(new URL("../slow_climb/scorer.py", import.meta.url));
await access(new URL("../slow_climb/data_fetcher.py", import.meta.url));
await access(new URL("../slow_climb/main.py", import.meta.url));

const [page, panel, route] = await Promise.all([
  readFile(new URL("../app/page.js", import.meta.url), "utf8"),
  readFile(new URL("../app/components/SlowClimbPanel.js", import.meta.url), "utf8"),
  readFile(new URL("../app/api/slow-climb/route.js", import.meta.url), "utf8"),
]);

const nav = page.match(/<nav aria-label="工作区">([\s\S]*?)<\/nav>/)?.[1] || "";
assert.ok(nav.includes("慢牛爬坡"), "顶部工作区导航应包含“慢牛爬坡”入口");
assert.match(page, /<SlowClimbPanel\s+stocks=\{stockMap\.stocks\}\s*\/>/);
assert.match(panel, /import\s+\{\s*StockDays\s*\}\s+from\s+"\.\/TopicQuotes"/);
assert.match(panel, /<StockDays\b/);

for (const col of ["代码", "名称", "评级", "总分", "均线(30)", "K线(30)", "量价(25)", "位置(15)", "扣分", "最新价", "5日乖离%", "10日涨幅%", "5日均换手%", "流通市值(亿)"]) {
  assert.ok(panel.includes(col), `面板缺少关键展示列: ${col}`);
}
assert.match(panel, /pos_40/, "面板应展示调整后的近40日箱体分位 pos_40");
assert.match(panel, /导出 Excel \(\.xlsx\)/);
assert.match(panel, /导出 CSV/);
assert.match(route, /slow_climb\.main/);
assert.match(route, /action === "download"/);

console.log("slow climb UI contract passed");
