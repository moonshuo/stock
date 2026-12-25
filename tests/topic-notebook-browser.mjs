// Run against a production build with playwright-core installed in the test environment.
// The topic API is isolated so even a failed test cannot overwrite personal notes.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createNode } from "../app/lib/topicTree.js";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const browser = process.env.ENGINE === "webkit"
  ? await webkit.launch()
  : await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 785 } });
  page.setDefaultTimeout(12000);
  const roots = ["测试甲", "测试乙"].map(name => {
    const root = createNode(name);
    root.children.push(createNode("分支"));
    return root;
  });
  let data = { version: 1, revision: "sample", topics: roots };
  await page.route("**/api/custom-topics", route => {
    if (route.request().method() === "POST") data = route.request().postDataJSON();
    return route.fulfill({ json: data });
  });
  await page.goto(process.env.DEMO_URL || "http://127.0.0.1:31458/");
  const click = text => page.getByText(text, { exact: true }).first().click();
  await page.locator("input").first().fill("只做事实分析");
  await click("确认进入");
  await click("自定义题材库");
  await click("思维导图");
  for (const root of roots) {
    await page.locator(".tm-topic").filter({ hasText: root.title }).locator("button").first().click();
    await page.locator(".tm-node").getByText(root.title, { exact: true }).click();
    for (let i = 0; i < 4; i++) {
      await page.locator(".tm-toolbar").getByText("笔记", { exact: true }).click();
      await page.locator(".tn-book").waitFor();
      if (!i) {
        await click("添加笔记");
        await page.locator(".tn-book textarea").fill("长笔记".repeat(300));
      }
      if (i % 2) await page.keyboard.press("Escape");
      else await page.getByLabel("关闭笔记").click();
      await page.locator(".tn-book").waitFor({ state: "detached" });
      assert.equal(await page.locator(".tm-board").count(), 1, "关闭根节点笔记后只保留一张导图");
      assert.equal(await page.locator(".tm-zoom").count(), 1);
      assert.equal(await page.locator(".tm-node").count(), 2);
      if (i === 2) await click("分支");
    }
  }
} finally {
  await browser.close();
}
