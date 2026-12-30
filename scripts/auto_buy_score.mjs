/**
 * 早盘 09:30 自动拉取竞价并计算「一进二买入评分」，同时落盘锁定当日竞价快照。
 * 若腾讯行情日期与当日（Asia/Shanghai）不一致（非交易日），自动跳过落盘。
 */
async function main() {
  const url = "http://127.0.0.1:3000/api/first-board/buy-score?mode=live&save=1&source=scheduled_0930";
  const t0 = Date.now();
  const res = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(90_000),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const s = json.summary || {};
  const saNames = [...(json.gradeS || []), ...(json.gradeA || [])]
    .map((x) => `${x.name}(${x.grade}/${x.totalScore}分,竞价${Number.isFinite(x.openPct) ? `${x.openPct > 0 ? "+" : ""}${x.openPct}%` : "-"})`)
    .join("、");

  console.log(
    `[09:30自动买入评分] 观察池=${json.watchDate} -> 竞价日=${json.signalDate} 行情戳=${json.quoteTime || "无"} ` +
    `已落盘=${Boolean(json.savedSnapshot)} 非交易日跳过=${Boolean(json.skippedNonTradingDay)} ` +
    `S=${s.gradeSCount ?? 0} A=${s.gradeACount ?? 0} B=${s.gradeBCount ?? 0} C=${s.gradeCCount ?? 0} 高开/一字未参与=${s.skippedCount ?? 0} 耗时=${elapsed}s`,
  );
  if (saNames) {
    console.log(`[09:30 S+A买点名单] ${saNames}`);
  }
  if (json.aiAutoSummary?.quotaWarning) {
    console.warn(`[DeepSeek 额度预警] ${json.aiAutoSummary.quotaWarning.message}`);
  }
}

main().catch((err) => {
  console.error("[09:30自动买入评分失败]", err?.message || err);
  process.exit(1);
});
