"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Search, FolderPlus, Layers, ChevronDown, ChevronRight, X, CheckCircle2, Inbox } from "lucide-react";
import { StockDays } from "./TopicQuotes";

const NEW_TOPIC_VALUE = "__NEW_TOPIC__";

function fmtNum(val, digits = 2) {
  return Number.isFinite(Number(val)) ? Number(val).toFixed(digits) : "-";
}

function boardBadgeStyle(limitType) {
  if (limitType === "20cm") return { bg: "#fef3c7", fg: "#92400e", border: "#f59e0b" };
  if (limitType === "30cm") return { bg: "#fae8ff", fg: "#86198f", border: "#d946ef" };
  return { bg: "#fee2e2", fg: "#991b1b", border: "#f87171" };
}

export default function FirstBoardPanel({ stocks = [] }) {
  const [date, setDate] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [viewMode, setViewMode] = useState("all"); // all | classified | unclassified
  const [boardFilter, setBoardFilter] = useState("ALL"); // ALL | 10cm | 20cm | 30cm
  const [keyword, setKeyword] = useState("");
  const [showContinuous, setShowContinuous] = useState(false);
  const [selectedStock, setSelectedStock] = useState(null);

  // 每只未分类股票的归类表单状态：{ [code]: { topicId, subNodeId, newTopicTitle } }
  const [drafts, setDrafts] = useState({});
  const [submittingCode, setSubmittingCode] = useState("");
  const [parking, setParking] = useState(false);

  const stockByCode = useMemo(() => {
    const map = new Map();
    for (const s of stocks) {
      const code = String(s?.code || "").replace(/\D/g, "").padStart(6, "0").slice(-6);
      if (code && code !== "000000") map.set(code, s);
    }
    return map;
  }, [stocks]);

  useEffect(() => {
    if (!selectedStock) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setSelectedStock(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedStock]);

  async function loadFirstBoards(targetDate = "", forceRefresh = false) {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (targetDate) params.set("date", targetDate);
      if (forceRefresh) params.set("refresh", "1");
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/first-board${qs}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setData(json);
      if (!targetDate && json?.date) setDate(json.date);
    } catch (err) {
      setError(err.message || "加载首板数据失败");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    loadFirstBoards("");
  }, []);

  function updateDraft(code, patch) {
    setDrafts((prev) => ({
      ...prev,
      [code]: {
        topicId: "",
        subNodeId: "",
        newTopicTitle: "",
        ...(prev[code] || {}),
        ...patch,
      },
    }));
  }

  async function handleClassify(stock) {
    const draft = drafts[stock.code] || {};
    const isNew = draft.topicId === NEW_TOPIC_VALUE;
    if (!draft.topicId) {
      setError(`请先为 ${stock.name}(${stock.code}) 选择目标题材`);
      return;
    }
    if (isNew && !String(draft.newTopicTitle || "").trim()) {
      setError("请输入新题材名称");
      return;
    }

    setSubmittingCode(stock.code);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/first-board", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "classify",
          code: stock.code,
          name: stock.name,
          topicId: isNew ? "" : draft.topicId,
          subNodeId: isNew ? "" : draft.subNodeId || "",
          newTopicTitle: isNew ? String(draft.newTopicTitle).trim() : "",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setNotice(`已将 ${stock.name}(${stock.code}) 归类至「${json.topicTitle}${json.destTitle ? ` / ${json.destTitle}` : ""}」`);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[stock.code];
        return next;
      });
      await loadFirstBoards(data?.date || date, false);
    } catch (err) {
      setError(err.message || "归类失败");
    } finally {
      setSubmittingCode("");
    }
  }

  async function handleParkUnclassified() {
    const list = data?.unclassifiedStocks || [];
    if (!list.length) return;
    setParking(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/first-board", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "park_unclassified",
          stocks: list.map((s) => ({ code: s.code, name: s.name })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setNotice(
        json.addedCount > 0
          ? `已同步 ${json.addedCount} 只股票到自定义题材库的「未分类题材库」`
          : "当前所有未分类首板都已在「未分类题材库」中",
      );
      await loadFirstBoards(data?.date || date, false);
    } catch (err) {
      setError(err.message || "同步到未分类题材库失败");
    } finally {
      setParking(false);
    }
  }

  const kw = keyword.trim().toLowerCase();
  const matchFilter = (s) => {
    if (boardFilter !== "ALL" && s.limitType !== boardFilter) return false;
    if (!kw) return true;
    const hay = `${s.code} ${s.name} ${s.sectorHint || ""} ${(s.topics || []).map((t) => t.topicTitle).join(" ")}`.toLowerCase();
    return hay.includes(kw);
  };

  const filteredGroups = useMemo(() => {
    if (!data?.classifiedGroups) return [];
    return data.classifiedGroups
      .map((g) => {
        const list = g.stocks.filter((s) => matchFilter(s) || (kw && g.topicTitle.toLowerCase().includes(kw)));
        if (!list.length) return null;
        return {
          ...g,
          stocks: list,
          filteredCount: list.length,
          filteredAmountYi: Number(list.reduce((sum, s) => sum + (s.amountYi || 0), 0).toFixed(2)),
        };
      })
      .filter(Boolean);
  }, [data, boardFilter, kw]);

  const filteredUnclassified = useMemo(() => {
    return (data?.unclassifiedStocks || []).filter(matchFilter);
  }, [data, boardFilter, kw]);

  const summary = data?.summary;
  const topicOptions = data?.topicOptions || [];
  const activeSector = selectedStock ? stockByCode.get(selectedStock.code) : null;
  const unsyncedCount = (data?.unclassifiedStocks || []).filter((s) => !s.inUnclassifiedTopicNode).length;

  return (
    <section style={{ padding: "16px 20px 40px", display: "grid", gap: 14 }}>
      {/* Header & Controls */}
      <header
        style={{
          background: "#fff",
          border: "1px solid #d8e0e8",
          borderRadius: 12,
          padding: "14px 18px",
          display: "grid",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 19, color: "#0f172a" }}>每日首板展示 · 按题材库归类</h2>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: "#475569" }}>
              当日涨停且前一交易日未涨停（剔除 ST/退市） · 自动按「自定义题材库」归组，未命中股票归入「未分类题材库」等待归类
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <span>交易日</span>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (e.target.value) loadFirstBoards(e.target.value, false);
                }}
                style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              />
            </label>
            {(data?.availableDates || []).length > 0 && (
              <select
                value={data?.date || ""}
                onChange={(e) => {
                  setDate(e.target.value);
                  loadFirstBoards(e.target.value, false);
                }}
                style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 13 }}
              >
                {data.availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => loadFirstBoards(date || data?.date || "", true)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 12px",
                borderRadius: 8,
                border: "none",
                background: refreshing ? "#94a3b8" : "#2563eb",
                color: "#fff",
                fontWeight: 600,
                fontSize: 13,
                cursor: refreshing ? "wait" : "pointer",
              }}
            >
              <RefreshCw size={14} />
              {refreshing ? "正在刷新…" : "刷新当日行情"}
            </button>
          </div>
        </div>

        {summary && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              paddingTop: 10,
              borderTop: "1px solid #eef2f6",
              fontSize: 13,
              color: "#334155",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
              <span>
                对比前日 <strong>{data.prevDate || "-"}</strong>
              </span>
              <span>
                涨停总数 <strong>{summary.totalLimitUpCount}</strong>
              </span>
              <span>
                首板总数 <strong style={{ color: "#dc2626", fontSize: 15 }}>{summary.firstBoardCount}</strong>
                <span style={{ color: "#64748b", fontSize: 12, marginLeft: 4 }}>
                  (10cm:{summary.boardCounts?.["10cm"] || 0} / 20cm:{summary.boardCounts?.["20cm"] || 0}
                  {summary.boardCounts?.["30cm"] ? ` / 30cm:${summary.boardCounts["30cm"]}` : ""})
                </span>
              </span>
              <span>
                已归类 <strong style={{ color: "#15803d" }}>{summary.classifiedCount}</strong> 只（{summary.classifiedTopicCount} 个题材）
              </span>
              <span>
                未分类 <strong style={{ color: "#b45309" }}>{summary.unclassifiedCount}</strong> 只
              </span>
              <button
                type="button"
                onClick={() => setShowContinuous((v) => !v)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  padding: "3px 9px",
                  borderRadius: 6,
                  border: "1px solid #e2e8f0",
                  background: "#f8fafc",
                  color: "#475569",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                {showContinuous ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                连板参考 ({summary.continuousBoardCount})
              </button>
            </div>
          </div>
        )}

        {/* Filters */}
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {[
              { key: "all", label: `全部 (${summary?.firstBoardCount ?? 0})` },
              { key: "classified", label: `已归类题材 (${summary?.classifiedCount ?? 0})` },
              { key: "unclassified", label: `未分类题材库 (${summary?.unclassifiedCount ?? 0})` },
            ].map((tab) => {
              const active = viewMode === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setViewMode(tab.key)}
                  style={{
                    padding: "4px 11px",
                    borderRadius: 999,
                    border: active ? "1px solid #2563eb" : "1px solid #cbd5e1",
                    background: active ? "#eff6ff" : "#fff",
                    color: active ? "#1d4ed8" : "#475569",
                    fontWeight: active ? 600 : 400,
                    fontSize: 12.5,
                    cursor: "pointer",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
            <span style={{ width: 1, height: 16, background: "#e2e8f0", margin: "0 4px" }} />
            {["ALL", "10cm", "20cm", "30cm"].map((b) => {
              const active = boardFilter === b;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => setBoardFilter(b)}
                  style={{
                    padding: "4px 10px",
                    borderRadius: 6,
                    border: active ? "1px solid #0f172a" : "1px solid #cbd5e1",
                    background: active ? "#0f172a" : "#fff",
                    color: active ? "#fff" : "#475569",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  {b === "ALL" ? "全部板块" : b}
                </button>
              );
            })}
          </div>
          <div style={{ position: "relative", minWidth: 230 }}>
            <Search size={14} style={{ position: "absolute", left: 9, top: 8, color: "#94a3b8" }} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索代码、名称、题材或产业…"
              style={{
                width: "100%",
                padding: "5px 10px 5px 28px",
                borderRadius: 7,
                border: "1px solid #cbd5e1",
                fontSize: 12.5,
              }}
            />
          </div>
        </div>
      </header>

      {data?.warning && (
        <div style={{ padding: "10px 14px", borderRadius: 10, background: "#fffbeb", border: "1px solid #fcd34d", color: "#92400e", fontSize: 13 }}>
          {data.warning}
        </div>
      )}
      {error && (
        <div role="alert" style={{ padding: "10px 14px", borderRadius: 10, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 13 }}>
          {error}
        </div>
      )}
      {notice && (
        <div style={{ padding: "10px 14px", borderRadius: 10, background: "#f0fdf4", border: "1px solid #86efac", color: "#166534", fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
          <CheckCircle2 size={15} /> {notice}
        </div>
      )}

      {/* Optional continuous boards strip */}
      {showContinuous && (data?.continuousBoards || []).length > 0 && (
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: "12px 16px" }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "#334155", marginBottom: 8 }}>
            当日连板股票（已排除出首板池，仅作参考 · 共 {data.continuousBoards.length} 只）
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {data.continuousBoards.map((s) => (
              <button
                key={s.code}
                type="button"
                onClick={() => setSelectedStock(s)}
                style={{
                  padding: "4px 10px",
                  borderRadius: 999,
                  border: "1px solid #fecaca",
                  background: "#fef2f2",
                  color: "#991b1b",
                  fontSize: 12.5,
                  cursor: "pointer",
                }}
              >
                {s.name} ({s.code}) +{fmtNum(s.changePct)}%
              </button>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ padding: 36, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8" }}>
          正在加载首板涨停与题材归类…
        </div>
      ) : (
        <>
          {/* Classified Groups */}
          {viewMode !== "unclassified" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 700, color: "#0f172a" }}>
                <Layers size={16} color="#2563eb" />
                已按题材库归类（{filteredGroups.length} 个题材）
              </div>
              {filteredGroups.length === 0 ? (
                <div style={{ padding: 24, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8" }}>
                  当前筛选条件下暂无已归类的首板股票。
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(460px, 1fr))", gap: 12 }}>
                  {filteredGroups.map((group) => (
                    <div
                      key={group.topicId}
                      style={{
                        background: "#fff",
                        border: "1px solid #d8e0e8",
                        borderRadius: 12,
                        overflow: "hidden",
                        display: "flex",
                        flexDirection: "column",
                      }}
                    >
                      <div
                        style={{
                          padding: "10px 14px",
                          background: "#f8fafc",
                          borderBottom: "1px solid #e2e8f0",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <div style={{ fontWeight: 700, color: "#0f172a", fontSize: 14.5 }}>{group.topicTitle}</div>
                        <div style={{ fontSize: 12, color: "#475569", display: "flex", gap: 10 }}>
                          <span>
                            首板 <b style={{ color: "#dc2626" }}>{group.filteredCount}</b> 只
                          </span>
                          <span>成交额 <b>{fmtNum(group.filteredAmountYi)}</b> 亿</span>
                        </div>
                      </div>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                        <thead>
                          <tr style={{ color: "#64748b", borderBottom: "1px solid #f1f5f9", textAlign: "right" }}>
                            <th style={{ padding: "6px 12px", textAlign: "left" }}>股票</th>
                            <th style={{ padding: "6px 8px", textAlign: "center" }}>板块</th>
                            <th style={{ padding: "6px 8px" }}>涨幅</th>
                            <th style={{ padding: "6px 8px" }}>最新价</th>
                            <th style={{ padding: "6px 12px" }}>成交额(亿)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.stocks.map((s) => {
                            const b = boardBadgeStyle(s.limitType);
                            return (
                              <tr key={`${group.topicId}-${s.code}`} style={{ borderBottom: "1px solid #f8fafc", textAlign: "right" }}>
                                <td style={{ padding: "7px 12px", textAlign: "left" }}>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedStock(s)}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      padding: 0,
                                      color: "#1d4ed8",
                                      fontWeight: 600,
                                      cursor: "pointer",
                                      textDecoration: "underline",
                                      textUnderlineOffset: 2,
                                    }}
                                  >
                                    {s.name}
                                  </button>
                                  <span style={{ color: "#64748b", fontFamily: "monospace", marginLeft: 5, fontSize: 11.5 }}>{s.code}</span>
                                  {(s.matchedSubPath || s.sectorHint) && (
                                    <div style={{ color: "#94a3b8", fontSize: 11, marginTop: 1 }}>
                                      {[s.matchedSubPath, s.sectorHint].filter(Boolean).join(" · ")}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: "7px 8px", textAlign: "center" }}>
                                  <span style={{ padding: "1px 6px", borderRadius: 999, background: b.bg, color: b.fg, border: `1px solid ${b.border}`, fontSize: 11, fontWeight: 600 }}>
                                    {s.limitType}
                                  </span>
                                </td>
                                <td style={{ padding: "7px 8px", color: "#dc2626", fontWeight: 600 }}>+{fmtNum(s.changePct)}%</td>
                                <td style={{ padding: "7px 8px" }}>{fmtNum(s.price)}</td>
                                <td style={{ padding: "7px 12px" }}>{fmtNum(s.amountYi)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Unclassified Topic Library */}
          {viewMode !== "classified" && (
            <div style={{ background: "#fff", border: "1px solid #f59e0b", borderRadius: 12, overflow: "hidden" }}>
              <div
                style={{
                  padding: "12px 16px",
                  background: "#fffbeb",
                  borderBottom: "1px solid #fde68a",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Inbox size={17} color="#b45309" />
                  <strong style={{ color: "#92400e", fontSize: 15 }}>未分类题材库（待分类）</strong>
                  <span style={{ padding: "1px 8px", borderRadius: 999, background: "#fef3c7", color: "#92400e", border: "1px solid #f59e0b", fontSize: 12, fontWeight: 600 }}>
                    {filteredUnclassified.length} 只
                  </span>
                </div>
                {(data?.unclassifiedStocks || []).length > 0 && (
                  <button
                    type="button"
                    disabled={parking || unsyncedCount === 0}
                    onClick={handleParkUnclassified}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "6px 12px",
                      borderRadius: 8,
                      border: "1px solid #d97706",
                      background: unsyncedCount === 0 ? "#fef3c7" : "#d97706",
                      color: unsyncedCount === 0 ? "#92400e" : "#fff",
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: parking || unsyncedCount === 0 ? "default" : "pointer",
                    }}
                  >
                    <FolderPlus size={14} />
                    {parking
                      ? "同步中…"
                      : unsyncedCount === 0
                        ? "已全部同步至题材库「未分类题材库」"
                        : `一键同步到题材库「未分类题材库」(${unsyncedCount} 只新)`}
                  </button>
                )}
              </div>

              {filteredUnclassified.length === 0 ? (
                <div style={{ padding: 28, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                  太棒了，当前筛选条件下所有首板股票均已归入自定义题材库！
                </div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: "#f8fafc", color: "#475569", borderBottom: "1px solid #e2e8f0", textAlign: "right" }}>
                        <th style={{ padding: "8px 12px", textAlign: "left" }}>代码 / 名称</th>
                        <th style={{ padding: "8px 10px", textAlign: "left" }}>产业分类参考</th>
                        <th style={{ padding: "8px 8px", textAlign: "center" }}>板块</th>
                        <th style={{ padding: "8px 8px" }}>涨幅</th>
                        <th style={{ padding: "8px 8px" }}>最新价</th>
                        <th style={{ padding: "8px 10px" }}>成交额(亿)</th>
                        <th style={{ padding: "8px 12px", textAlign: "left" }}>归类至自定义题材库</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUnclassified.map((s) => {
                        const b = boardBadgeStyle(s.limitType);
                        const draft = drafts[s.code] || {};
                        const selectedTopic = topicOptions.find((t) => t.id === draft.topicId);
                        const isNew = draft.topicId === NEW_TOPIC_VALUE;
                        const busy = submittingCode === s.code;
                        return (
                          <tr key={s.code} style={{ borderBottom: "1px solid #f1f5f9", textAlign: "right" }}>
                            <td style={{ padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" }}>
                              <button
                                type="button"
                                onClick={() => setSelectedStock(s)}
                                style={{
                                  background: "none",
                                  border: "none",
                                  padding: 0,
                                  color: "#1d4ed8",
                                  fontWeight: 600,
                                  cursor: "pointer",
                                  textDecoration: "underline",
                                  textUnderlineOffset: 2,
                                }}
                              >
                                {s.name}
                              </button>
                              <span style={{ fontFamily: "monospace", color: "#64748b", marginLeft: 6, fontSize: 12 }}>{s.code}</span>
                              {s.inUnclassifiedTopicNode && (
                                <span
                                  style={{
                                    marginLeft: 6,
                                    padding: "1px 5px",
                                    borderRadius: 4,
                                    background: "#fef3c7",
                                    color: "#92400e",
                                    fontSize: 10.5,
                                  }}
                                >
                                  已入库待分
                                </span>
                              )}
                            </td>
                            <td style={{ padding: "8px 10px", textAlign: "left", color: "#64748b", fontSize: 12 }}>
                              {s.sectorHint || "未归类"}
                            </td>
                            <td style={{ padding: "8px 8px", textAlign: "center" }}>
                              <span style={{ padding: "1px 6px", borderRadius: 999, background: b.bg, color: b.fg, border: `1px solid ${b.border}`, fontSize: 11, fontWeight: 600 }}>
                                {s.limitType}
                              </span>
                            </td>
                            <td style={{ padding: "8px 8px", color: "#dc2626", fontWeight: 600, whiteSpace: "nowrap" }}>+{fmtNum(s.changePct)}%</td>
                            <td style={{ padding: "8px 8px" }}>{fmtNum(s.price)}</td>
                            <td style={{ padding: "8px 10px" }}>{fmtNum(s.amountYi)}</td>
                            <td style={{ padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" }}>
                              <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                                <select
                                  value={draft.topicId || ""}
                                  onChange={(e) => updateDraft(s.code, { topicId: e.target.value, subNodeId: "" })}
                                  style={{ padding: "4px 6px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12 }}
                                >
                                  <option value="">选择题材…</option>
                                  {topicOptions.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.title}
                                    </option>
                                  ))}
                                  <option value={NEW_TOPIC_VALUE}>+ 新建题材…</option>
                                </select>
                                {isNew ? (
                                  <input
                                    value={draft.newTopicTitle || ""}
                                    onChange={(e) => updateDraft(s.code, { newTopicTitle: e.target.value })}
                                    placeholder="新题材名称"
                                    style={{ width: 110, padding: "4px 6px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12 }}
                                  />
                                ) : (
                                  selectedTopic && selectedTopic.subfolders.length > 0 && (
                                    <select
                                      value={draft.subNodeId || ""}
                                      onChange={(e) => updateDraft(s.code, { subNodeId: e.target.value })}
                                      style={{ padding: "4px 6px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12 }}
                                    >
                                      <option value="">根层级</option>
                                      {selectedTopic.subfolders.map((sub) => (
                                        <option key={sub.id} value={sub.id}>
                                          {sub.path}
                                        </option>
                                      ))}
                                    </select>
                                  )
                                )}
                                <button
                                  type="button"
                                  disabled={busy || !draft.topicId}
                                  onClick={() => handleClassify(s)}
                                  style={{
                                    padding: "4px 10px",
                                    borderRadius: 6,
                                    border: "none",
                                    background: busy || !draft.topicId ? "#cbd5e1" : "#166534",
                                    color: "#fff",
                                    fontSize: 12,
                                    fontWeight: 600,
                                    cursor: busy || !draft.topicId ? "default" : "pointer",
                                  }}
                                >
                                  {busy ? "保存中" : "归类"}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Stock detail drawer */}
      {selectedStock && (
        <>
          <div className="tm-stock-sheet-backdrop" onClick={() => setSelectedStock(null)} />
          <aside className="tm-stock-sheet" role="dialog" aria-label="个股行情">
            <div className="tm-stock-sheet-head">
              <div>
                <strong>{selectedStock.name}</strong>{" "}
                <span style={{ fontFamily: "monospace", color: "#64748b" }}>{selectedStock.code}</span>
              </div>
              <button type="button" onClick={() => setSelectedStock(null)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="tm-stock-sheet-body">
              <StockDays code={selectedStock.code} day={data?.date || date} quote={selectedStock} />
              {activeSector && (
                <div style={{ marginTop: 14, padding: 12, borderRadius: 8, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 12.5 }}>
                  <strong>产业分类：</strong>
                  {(activeSector.classifications || [])
                    .map((c) => [c.primary_sector, c.secondary_sector, ...(c.tertiary_sectors || [])].filter(Boolean).join(" / "))
                    .join("；") || activeSector.primary_sector || "未归类"}
                  {activeSector.product_tags?.length > 0 && (
                    <div style={{ marginTop: 6, color: "#475569" }}>
                      <strong>标签：</strong>
                      {activeSector.product_tags.join("、")}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </>
      )}
    </section>
  );
}
