/**
 * 收盘后自动 AI 题材归类与概念全量成分同步脚本
 * 优先请求本机运行的 Web 服务（确保进程内缓存即时更新），若不可达则直接退出并记录日志。
 */
function getTodayCstDate() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function parseDateArg(argv) {
  const idx = argv.indexOf("--date");
  if (idx >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(argv[idx + 1] || ""))) {
    return argv[idx + 1];
  }
  return getTodayCstDate();
}

async function main() {
  const targetDate = parseDateArg(process.argv.slice(2));
  const url = "http://127.0.0.1:3000/api/first-board/ai-classify";
  const t0 = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date: targetDate, onlyUnclassified: true, maxTotalStocks: 60 }),
    signal: AbortSignal.timeout(120_000),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[自动AI归类] 日期=${targetDate} 处理=${json.processedCount ?? 0} 新归类=${json.newlyClassifiedCount ?? 0} 淘汰清理=${json.prunedCount ?? 0} ` +
    `新建根题材=[${(json.createdRoots || []).join(",")}] 新建子分组=[${(json.createdSubGroups || []).join(",")}] ` +
    `同步概念=${(json.syncedConcepts || []).length}个 余额=${json.balanceInfo?.totalBalance ?? "未知"} ${json.balanceInfo?.currency || ""} 耗时=${elapsed}s`,
  );
  if (json.quotaWarning) {
    console.warn(`[DeepSeek 额度预警] ${json.quotaWarning.code}: ${json.quotaWarning.message}`);
  }
}

main().catch((err) => {
  console.error("[自动AI归类失败]", err?.message || err);
  process.exit(1);
});
