import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  filterHighRelevanceCodes,
  loadConceptRegistry,
  persistConceptRegistry,
} from "../lib/concept-registry.js";

const ROOT = process.cwd();
const SECTOR_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");

async function main() {
  const [registry, sectorMapRaw] = await Promise.all([
    loadConceptRegistry(),
    readFile(SECTOR_MAP_PATH, "utf8").then((t) => JSON.parse(t)),
  ]);

  const linkToRoot = new Map();
  for (const [rootTitle, cList] of Object.entries(registry.topicConceptLinks || {})) {
    for (const cName of cList || []) {
      if (!linkToRoot.has(cName)) linkToRoot.set(cName, rootTitle);
    }
  }

  const names = Object.keys(registry.concepts || {});
  console.log(`准备对 ${names.length} 个存量概念执行【高相关核心股】核验重筛…`);

  for (const name of names) {
    const entry = registry.concepts[name];
    if (!entry || !Array.isArray(entry.codes) || !entry.codes.length) continue;
    const rootTopicTitle = linkToRoot.get(name) || name;
    const hr = await filterHighRelevanceCodes({
      conceptName: name,
      rootTopicTitle,
      candidateCodes: entry.codes,
      sectorMapData: sectorMapRaw,
    });
    entry.highRelCodes = hr.highRelCodes;
    entry.highRelCount = hr.highRelCodes.length;
    entry.highRelMethod = hr.method;
    entry.highRelVerifiedAt = new Date().toISOString();
    registry.concepts[name] = entry;
    console.log(`  [${hr.method}] ${name} (→ ${rootTopicTitle}): ${entry.codes.length} -> ${hr.highRelCodes.length} 只高相关`);
    if (hr.quotaWarning) {
      console.warn("  [额度预警]", hr.quotaWarning.message);
    }
  }

  persistConceptRegistry(registry);
  console.log("全部存量概念高相关核心股已落盘更新。");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
