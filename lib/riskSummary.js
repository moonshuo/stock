export function riskSummary(row, now = Date.now()) {
  const updated = Date.parse(row?.updated_at);
  const events = (row?.events || []).filter(e => e.case_status !== "已结束")
    .sort((a,b) => b.risk_level-a.risk_level || b.announcement_date.localeCompare(a.announcement_date));
  const error = !row ? "尚未完成历史扫描" : row.error ? "公告抓取或正文核验不完整"
    : !Number.isFinite(updated) || now-updated > 36*3600000 ? "公告数据已过期" : "";
  return {level:error ? -1 : events[0]?.risk_level || 0, events, error,
    name:row?.stock_name, updated:row?.updated_at};
}
