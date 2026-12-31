const url = "http://127.0.0.1:3000/api/first-board/intraday-monitor?refresh=1&save=1&source=scheduled_5m";
const startedAt = Date.now();

try {
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(45_000),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`[盘中5分监测] 请求失败 HTTP ${res.status}: ${text.slice(0, 300)}`);
    process.exit(1);
  }
  const data = JSON.parse(text);
  const s = data.summary || {};
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[盘中5分监测] 观察池=${data.watchDate} -> 监测日=${data.signalDate} ${data.timeLabel || ""} 行情戳=${data.quoteTime || "-"} 已落盘=${Boolean(data.savedSnapshot)} 非交易日跳过=${Boolean(data.skippedNonTradingDay)} S=${s.gradeSCount ?? 0} A=${s.gradeACount ?? 0} B=${s.gradeBCount ?? 0} 跟踪=${s.trackedCount ?? 0} 新触发=${s.newSignalCount ?? 0} 耗时=${elapsed}s`,
  );
  if (Array.isArray(data.newlyTriggered) && data.newlyTriggered.length > 0) {
    console.log(
      `[盘中新信号] ${data.newlyTriggered.map((x) => `${x.name}(${x.grade}/${x.totalScore}分,现价${x.pct > 0 ? "+" : ""}${x.pct}%)`).join("、")}`,
    );
  }
} catch (error) {
  console.error(`[盘中5分监测] 执行异常：${error.message}`);
  process.exit(1);
}
