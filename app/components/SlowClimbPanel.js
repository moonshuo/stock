"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { Download, Play, RefreshCw, Search, ChevronDown, ChevronRight, Filter, X } from "lucide-react";
import { StockDays } from "./TopicQuotes";

const REJECTION_LABELS = {
  excluded_board: "非目标板块",
  is_st: "ST/退市风险",
  missing_list_date: "缺上市日期",
  insufficient_list_days: "上市未满120天",
  suspended_or_date_mismatch: "停牌或无当日K线",
  suspended: "当日停牌",
  insufficient_indicator_bars: "有效K线不足",
  invalid_price: "价格数据异常",
  circ_mv_out_of_range: "流通市值不在区间",
  ma_unavailable: "均线未就绪",
  trend_not_turning: "短期均线未拐头向上",
  below_ma20: "未站上20日线",
  no_vol_expand: "量能未放大(VMA5/10<1.10)",
  missing_turnover: "缺换手率数据",
  low_liquidity: "近5日均换手<0.8%",
  turn_not_expanded: "换手未较底部放大(≥1.15x)",
  bias_5_out_of_range: "5日乖离超8.5%",
  recent_crash: "近10日出现暴跌/跌停",
  not_bull_ma_alignment: "未形成多头排列",
  short_ma_not_rising: "5/10日线未同步向上",
  missing_pct_chg: "缺涨跌幅",
  latest_day_limit_up: "最新日涨停",
  too_many_recent_limit_ups: "近10日涨停>1次",
  missing_ma10_window: "MA10窗口不足",
  broke_ma10_support: "近10日跌破10日线>2次",
};

const GRADE_COLORS = {
  S级: { bg: "#fef3c7", fg: "#92400e", border: "#f59e0b" },
  A级: { bg: "#dcfce7", fg: "#166534", border: "#22c55e" },
  B级: { bg: "#dbeafe", fg: "#1e40af", border: "#60a5fa" },
  C级: { bg: "#f1f5f9", fg: "#475569", border: "#cbd5e1" },
};

function fmtNum(val, digits = 2) {
  return Number.isFinite(Number(val)) ? Number(val).toFixed(digits) : "-";
}

export default function SlowClimbPanel({ stocks = [] }) {
  const [date, setDate] = useState("");
  const [minCircMv, setMinCircMv] = useState(30);
  const [maxCircMv, setMaxCircMv] = useState(300);
  const [minScore, setMinScore] = useState(65);
  const [gradeFilter, setGradeFilter] = useState("ALL");
  const [keyword, setKeyword] = useState("");
  const [expandedCode, setExpandedCode] = useState("");
  const [showFunnelDetail, setShowFunnelDetail] = useState(false);
  const [selectedStock, setSelectedStock] = useState(null);

  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState("");

  const stockByCode = useMemo(() => {
    const map = new Map();
    for (const stock of stocks) {
      const code = String(stock?.code || "").replace(/\D/g, "").padStart(6, "0").slice(-6);
      if (code && code !== "000000") map.set(code, stock);
    }
    return map;
  }, [stocks]);

  useEffect(() => {
    if (!selectedStock) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") setSelectedStock(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedStock]);

  async function loadSavedSnapshot(targetDate = "") {
    setError("");
    setInitialLoading(true);
    try {
      const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : "";
      const res = await fetch(`/api/slow-climb${qs}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setPayload(data);
      if (data.as_of_date && !targetDate) setDate(data.as_of_date);
    } catch (err) {
      setError(err.message);
    } finally {
      setInitialLoading(false);
    }
  }

  useEffect(() => {
    loadSavedSnapshot("");
  }, []);

  async function runScan({ localOnly = false, refresh = false } = {}) {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/slow-climb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: date || undefined,
          min_circ_mv: Number(minCircMv),
          max_circ_mv: Number(maxCircMv),
          min_score: Number(minScore),
          local_only: localOnly,
          refresh,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
      setPayload(data);
      if (data.as_of_date) setDate(data.as_of_date);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  const candidates = payload?.candidates || [];
  const filteredCandidates = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return candidates.filter((item) => {
      if (gradeFilter !== "ALL" && item.grade !== gradeFilter) return false;
      if (!kw) return true;
      const sec = item.sector || {};
      const haystack = [
        item.code,
        item.name,
        sec.primary,
        sec.secondary,
        sec.tertiary,
        ...(sec.product_tags || []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(kw);
    });
  }, [candidates, gradeFilter, keyword]);

  const summary = payload?.summary;
  const activeDate = payload?.as_of_date || date;
  const quoteDay = activeDate || payload?.available_dates?.[0] || "";
  const selectedStockMeta = selectedStock ? stockByCode.get(selectedStock.code) : null;

  return (
    <section style={{ display: "grid", gap: 14, padding: "4px 0 24px" }}>
      <header
        style={{
          background: "#ffffff",
          border: "1px solid #d8e0e8",
          borderRadius: 12,
          padding: "16px 18px",
          display: "grid",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 19, color: "#0f172a" }}>量价共振 · 趋势初现选股系统</h2>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: "#475569" }}>
              仅沪深主板 · 均线拐头(MA5&gt;MA10且站上MA20) · VMA5/10≥1.10或底部放量中继 · 换手较底部放大≥1.15倍 · 近10日无暴跌跌停 · 不限涨停 · 5日乖离≤8.5% · 流通市值 {minCircMv}~{maxCircMv} 亿
            </p>
          </div>
          {payload?.downloads && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a
                href={payload.downloads.xlsx}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "7px 12px",
                  borderRadius: 8,
                  background: "#166534",
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: 600,
                  textDecoration: "none",
                }}
              >
                <Download size={14} /> 导出 Excel (.xlsx)
              </a>
              <a
                href={payload.downloads.csv}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "7px 12px",
                  borderRadius: 8,
                  border: "1px solid #cbd5e1",
                  background: "#f8fafc",
                  color: "#1e293b",
                  fontSize: 13,
                  fontWeight: 500,
                  textDecoration: "none",
                }}
              >
                <Download size={14} /> 导出 CSV
              </a>
            </div>
          )}
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 12,
            alignItems: "center",
            paddingTop: 10,
            borderTop: "1px solid #eef2f6",
            fontSize: 13,
          }}
        >
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span>评分日期</span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>

          {(payload?.available_dates || []).length > 0 && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span>已存快照</span>
              <select
                value={activeDate || ""}
                onChange={(e) => {
                  setDate(e.target.value);
                  loadSavedSnapshot(e.target.value);
                }}
                style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              >
                {payload.available_dates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span>市值(亿)</span>
            <input
              type="number"
              value={minCircMv}
              min={1}
              max={5000}
              onChange={(e) => setMinCircMv(e.target.value)}
              style={{ width: 62, padding: "5px 6px", borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
            <span>~</span>
            <input
              type="number"
              value={maxCircMv}
              min={5}
              max={10000}
              onChange={(e) => setMaxCircMv(e.target.value)}
              style={{ width: 66, padding: "5px 6px", borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span>最低分</span>
            <input
              type="number"
              value={minScore}
              min={0}
              max={100}
              onChange={(e) => setMinScore(e.target.value)}
              style={{ width: 56, padding: "5px 6px", borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              padding: "4px 9px",
              borderRadius: 6,
              background: "#f1f5f9",
              color: "#334155",
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            范围：仅沪深主板
          </span>

          <button
            type="button"
            disabled={loading}
            onClick={() => runScan({ localOnly: false, refresh: false })}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 14px",
              borderRadius: 8,
              border: "none",
              background: loading ? "#94a3b8" : "#2563eb",
              color: "#fff",
              fontWeight: 600,
              cursor: loading ? "wait" : "pointer",
            }}
          >
            <Play size={14} />
            {loading ? "正在同步与评分…" : "运行全市场扫描"}
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => runScan({ localOnly: true, refresh: false })}
            title="不发起网络请求，直接基于本地 SQLite 已缓存日线极速重算"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "6px 12px",
              borderRadius: 8,
              border: "1px solid #cbd5e1",
              background: "#fff",
              color: "#334155",
              cursor: loading ? "wait" : "pointer",
            }}
          >
            <RefreshCw size={13} />
            本地缓存重算
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          style={{
            padding: "12px 16px",
            borderRadius: 10,
            background: "#fef2f2",
            border: "1px solid #fecaca",
            color: "#b91c1c",
            fontSize: 13,
          }}
        >
          {error}
        </div>
      )}

      {summary && (
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #d8e0e8",
            borderRadius: 12,
            padding: "12px 16px",
            display: "grid",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: 13, color: "#334155", alignItems: "center" }}>
              <span>
                交易日 <strong style={{ color: "#0f172a" }}>{summary.as_of_date}</strong>
              </span>
              <span>
                全市场标的池 <strong>{summary.total_universe_count}</strong> 只
              </span>
              <span>
                硬性过滤通过 <strong style={{ color: "#0369a1" }}>{summary.hard_filter_passed}</strong> 只
              </span>
              <span>
                最终上榜 <strong style={{ color: "#15803d", fontSize: 15 }}>{summary.selected_count}</strong> 只
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowFunnelDetail((v) => !v)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "4px 10px",
                borderRadius: 6,
                border: "1px solid #e2e8f0",
                background: "#f8fafc",
                fontSize: 12,
                color: "#475569",
                cursor: "pointer",
              }}
            >
              <Filter size={12} />
              {showFunnelDetail ? "收起剔除漏斗" : "查看硬过滤剔除原因"}
            </button>
          </div>

          {showFunnelDetail && summary.rejection_counts && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 6, borderTop: "1px dashed #e2e8f0" }}>
              {Object.entries(summary.rejection_counts)
                .sort((a, b) => b[1] - a[1])
                .map(([key, count]) => (
                  <span
                    key={key}
                    style={{
                      padding: "3px 9px",
                      borderRadius: 999,
                      background: "#f1f5f9",
                      color: "#475569",
                      fontSize: 12,
                    }}
                  >
                    {REJECTION_LABELS[key] || key}: <b>{count}</b>
                  </span>
                ))}
              {summary.below_min_score > 0 && (
                <span style={{ padding: "3px 9px", borderRadius: 999, background: "#fef9c3", color: "#854d0e", fontSize: 12 }}>
                  总分低于 {minScore} 分: <b>{summary.below_min_score}</b>
                </span>
              )}
            </div>
          )}

          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { key: "ALL", label: `全部 (${candidates.length})` },
                { key: "S级", label: `S级 ≥85 (${summary.grade_counts?.["S级"] || 0})` },
                { key: "A级", label: `A级 75~84 (${summary.grade_counts?.["A级"] || 0})` },
                { key: "B级", label: `B级 65~74 (${summary.grade_counts?.["B级"] || 0})` },
              ].map((tab) => {
                const active = gradeFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setGradeFilter(tab.key)}
                    style={{
                      padding: "5px 11px",
                      borderRadius: 999,
                      border: active ? "1px solid #2563eb" : "1px solid #cbd5e1",
                      background: active ? "#eff6ff" : "#fff",
                      color: active ? "#1d4ed8" : "#475569",
                      fontWeight: active ? 600 : 400,
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div style={{ position: "relative", minWidth: 230 }}>
              <Search size={14} style={{ position: "absolute", left: 9, top: 8, color: "#94a3b8" }} />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选代码、名称、所属产业板块…"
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
        </div>
      )}

      {initialLoading ? (
        <div style={{ padding: 32, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8" }}>
          正在读取量价趋势选股快照…
        </div>
      ) : payload?.empty ? (
        <div style={{ padding: 36, textAlign: "center", color: "#475569", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8" }}>
          <p style={{ margin: "0 0 12px", fontSize: 14 }}>{payload.message}</p>
          <button
            type="button"
            disabled={loading}
            onClick={() => runScan({ localOnly: false })}
            style={{
              padding: "8px 18px",
              borderRadius: 8,
              border: "none",
              background: "#2563eb",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            立即运行全市场扫描
          </button>
        </div>
      ) : (
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #d8e0e8",
            borderRadius: 12,
            overflowX: "auto",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, whiteSpace: "nowrap" }}>
            <thead>
              <tr style={{ background: "#f8fafc", borderBottom: "1px solid #e2e8f0", color: "#334155", textAlign: "right" }}>
                <th style={{ padding: "10px 10px", textAlign: "center" }}>#</th>
                <th style={{ padding: "10px 10px", textAlign: "left" }}>代码</th>
                <th style={{ padding: "10px 10px", textAlign: "left" }}>名称</th>
                <th style={{ padding: "10px 10px", textAlign: "left" }}>所属产业分类</th>
                <th style={{ padding: "10px 10px", textAlign: "center" }}>评级</th>
                <th style={{ padding: "10px 10px" }}>总分</th>
                <th style={{ padding: "10px 10px" }}>均线(30)</th>
                <th style={{ padding: "10px 10px" }}>趋势/K线(25)</th>
                <th style={{ padding: "10px 10px" }}>量价(30)</th>
                <th style={{ padding: "10px 10px" }}>位置(15)</th>
                <th style={{ padding: "10px 10px" }}>扣分</th>
                <th style={{ padding: "10px 10px" }}>最新价</th>
                <th style={{ padding: "10px 10px" }}>5日乖离%</th>
                <th style={{ padding: "10px 10px" }}>10日涨幅%</th>
                <th style={{ padding: "10px 10px" }}>5日均换手%</th>
                <th style={{ padding: "10px 10px" }}>流通市值(亿)</th>
                <th style={{ padding: "10px 12px", textAlign: "center" }}>详情</th>
              </tr>
            </thead>
            <tbody>
              {filteredCandidates.length === 0 ? (
                <tr>
                  <td colSpan={17} style={{ padding: 28, textAlign: "center", color: "#64748b" }}>
                    当前筛选条件下没有匹配的候选股票。
                  </td>
                </tr>
              ) : (
                filteredCandidates.map((item, idx) => {
                  const row = item.row || {};
                  const sec = item.sector;
                  const badge = GRADE_COLORS[item.grade] || GRADE_COLORS["C级"];
                  const isExpanded = expandedCode === item.code;
                  const m = item.metrics || {};
                  const b = item.breakdown || {};
                  return (
                    <Fragment key={item.code}>
                      <tr
                        style={{
                          borderBottom: "1px solid #f1f5f9",
                          background: isExpanded ? "#f8fafc" : "#fff",
                          textAlign: "right",
                        }}
                      >
                        <td style={{ padding: "9px 10px", textAlign: "center", color: "#64748b" }}>{idx + 1}</td>
                        <td style={{ padding: "9px 10px", textAlign: "left", fontFamily: "monospace", fontWeight: 600 }}>
                          {item.code}
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "left" }}>
                          <button
                            type="button"
                            onClick={() => setSelectedStock({ code: item.code, name: item.name })}
                            title={`查看 ${item.name} 个股行情`}
                            style={{
                              background: "none",
                              border: "none",
                              padding: 0,
                              color: "#1d4ed8",
                              fontWeight: 600,
                              cursor: "pointer",
                              textDecoration: "underline",
                              textUnderlineOffset: 3,
                            }}
                          >
                            {item.name}
                          </button>
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "left", color: "#475569", maxWidth: 230, overflow: "hidden", textOverflow: "ellipsis" }}>
                          {sec ? [sec.primary, sec.secondary, sec.tertiary].filter(Boolean).join(" / ") || "-" : <span style={{ color: "#94a3b8" }}>未归类</span>}
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "center" }}>
                          <span
                            style={{
                              display: "inline-block",
                              padding: "2px 8px",
                              borderRadius: 999,
                              background: badge.bg,
                              color: badge.fg,
                              border: `1px solid ${badge.border}`,
                              fontWeight: 700,
                              fontSize: 12,
                            }}
                          >
                            {item.grade}
                          </span>
                        </td>
                        <td style={{ padding: "9px 10px", fontWeight: 700, color: "#0f172a", fontSize: 14 }}>{item.total_score}</td>
                        <td style={{ padding: "9px 10px" }}>{item.ma_score}</td>
                        <td style={{ padding: "9px 10px" }}>{item.kline_score}</td>
                        <td style={{ padding: "9px 10px" }}>{item.vol_score}</td>
                        <td style={{ padding: "9px 10px" }}>{item.pos_score}</td>
                        <td style={{ padding: "9px 10px", color: item.penalty > 0 ? "#dc2626" : "#94a3b8", fontWeight: item.penalty > 0 ? 700 : 400 }}>
                          {item.penalty > 0 ? `-${item.penalty}` : "0"}
                        </td>
                        <td style={{ padding: "9px 10px", fontWeight: 600 }}>{fmtNum(row["最新价"])}</td>
                        <td style={{ padding: "9px 10px", color: "#0369a1" }}>{fmtNum(row["5日乖离%"])}%</td>
                        <td style={{ padding: "9px 10px", color: Number(row["10日涨幅%"]) >= 0 ? "#dc2626" : "#15803d" }}>
                          {Number(row["10日涨幅%"]) > 0 ? "+" : ""}
                          {fmtNum(row["10日涨幅%"])}%
                        </td>
                        <td style={{ padding: "9px 10px" }}>{fmtNum(row["5日均换手%"])}%</td>
                        <td style={{ padding: "9px 10px" }}>{fmtNum(row["流通市值(亿)"])}</td>
                        <td style={{ padding: "9px 12px", textAlign: "center" }}>
                          <button
                            type="button"
                            onClick={() => setExpandedCode(isExpanded ? "" : item.code)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              padding: "3px 8px",
                              borderRadius: 6,
                              border: "1px solid #cbd5e1",
                              background: "#fff",
                              fontSize: 12,
                              cursor: "pointer",
                            }}
                          >
                            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            明细
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr style={{ background: "#f8fafc", borderBottom: "1px solid #e2e8f0" }}>
                          <td colSpan={17} style={{ padding: "12px 16px", whiteSpace: "normal" }}>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, fontSize: 12.5 }}>
                              <div style={{ background: "#fff", padding: 10, borderRadius: 8, border: "1px solid #e2e8f0" }}>
                                <strong>维度一：量价配合与持续放量（{item.vol_score}/30）</strong>
                                <p style={{ margin: "6px 0 0", color: "#475569" }}>
                                  • 相对底部换手放大：<b>{b.turn_expand ?? "-"}分</b>（{m.turn_expand ?? "-"}倍，近5日均 {m.avg_turn_5_pct ?? "-"}% / 底部基准 {m.turn_base_pct ?? "-"}%）<br />
                                  • 短期堆量比(VMA5/10)：<b>{b.vol_stack ?? "-"}分</b>（{m.vol_stack ?? "-"}）<br />
                                  • 量能抬升：<b>{b.vol_rise ?? "-"}分</b>（较3日前 {m.vol_rise_3 ? "↑" : "→"} / 较5日前 {m.vol_rise_5 ? "↑" : "→"} / 超VMA20 {m.vol_above_vma20 ? "是" : "否"}）<br />
                                  • 标准化阳放阴缩：<b>{b.ud_vol ?? "-"}分</b>（{m.norm_ud_ratio ?? m.ud_ratio ?? "-"}）
                                </p>
                              </div>
                              <div style={{ background: "#fff", padding: 10, borderRadius: 8, border: "1px solid #e2e8f0" }}>
                                <strong>维度二：均线趋势与斜率强度（{item.ma_score}/30）</strong>
                                <p style={{ margin: "6px 0 0", color: "#475569" }}>
                                  • 趋势结构({m.trend_mode || "-"})：<b>{b.ma_struct ?? "-"}分</b>（MA5={m.ma5 ?? "-"} / MA10={m.ma10 ?? "-"} / MA20={m.ma20 ?? "-"}）<br />
                                  • 5日线推升斜率：<b>{b.slope_5 ?? "-"}分</b>（{m.slope_5_pct ?? "-"}%，不惩罚陡坡）<br />
                                  • 5日乖离舒适度：<b>{b.bias_5 ?? "-"}分</b>（乖离 {m.bias_5_pct ?? "-"}%）
                                </p>
                              </div>
                              <div style={{ background: "#fff", padding: 10, borderRadius: 8, border: "1px solid #e2e8f0" }}>
                                <strong>维度三：趋势流畅度与K线质量（{item.kline_score}/25）</strong>
                                <p style={{ margin: "6px 0 0", color: "#475569" }}>
                                  • 趋势流畅度(R²)：<b>{b.smoothness ?? "-"}分</b>（有效 {m.eff_r2 ?? "-"} · 12日 {m.r2_12 ?? "-"} / 7日 {m.r2_7 ?? "-"}）<br />
                                  • 近10日最大单日跌幅：<b>{b.drawdown_ctrl ?? "-"}分</b>（{m.worst_drop_10_pct ?? "-"}%）<br />
                                  • 重心抬升与承接：<b>{b.step_hold ?? "-"}分</b>（均价抬升 {m.step_up ? "是" : "否"} / 近3日守MA5 {m.hold_ma5 ? "是" : "否"}）<br />
                                  • 近10日参考涨幅：{m.ret_10_pct ?? "-"}%
                                </p>
                              </div>
                              <div style={{ background: "#fff", padding: 10, borderRadius: 8, border: "1px solid #e2e8f0" }}>
                                <strong>维度四：筹码位置与底部蓄势（{item.pos_score}/15）</strong>
                                <p style={{ margin: "6px 0 0", color: "#475569" }}>
                                  • 近40日价格分位(pos_40)：<b>{b.pos_40 ?? "-"}分</b>（{(Number(m.pos_40 || 0) * 100).toFixed(1)}%）<br />
                                  • 底部反转/试盘/新高突破：<b>{b.base_or_trial ?? "-"}分</b>
                                  {m.base_trigger ? `（${m.base_trigger}${m.trial_date ? ` · 试盘 ${m.trial_date} +${m.trial_pct_chg}%` : ""}）` : "（未触发）"}
                                  <br />
                                  • 前期回撤/反弹：{m.base_drawdown_pct ?? "-"}% / {m.base_rebound_pct ?? "-"}%
                                  <br />
                                  • 上市日期：{item.list_date || "-"}
                                  {item.penalty_reasons?.length > 0 && (
                                    <>
                                      <br />
                                      <span style={{ color: "#dc2626", fontWeight: 600 }}>• 风险扣分：{item.penalty_reasons.join("、")}</span>
                                    </>
                                  )}
                                </p>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {selectedStock && (
        <>
          <div className="tm-stock-sheet-backdrop" onClick={() => setSelectedStock(null)} />
          <aside className="tm-stock-sheet" role="dialog" aria-label="个股行情">
            <div className="tm-line">
              <strong>个股行情</strong>
              <button type="button" aria-label="关闭" onClick={() => setSelectedStock(null)}>
                <X size={16} />
              </button>
            </div>
            <h3>
              {selectedStock.name} {selectedStock.code}
            </h3>
            {quoteDay && (
              <StockDays
                key={selectedStock.code + quoteDay}
                code={selectedStock.code}
                day={quoteDay}
              />
            )}
            <h4>股票分类</h4>
            {selectedStockMeta?.classifications?.map((c, i) => (
              <article key={i}>
                <b>
                  {c.primary_sector} › {c.secondary_sector}
                </b>
                <p>{c.tertiary_sectors?.join(" · ")}</p>
              </article>
            ))}
            {!selectedStockMeta?.classifications?.length && <p>暂无产业分类</p>}
            {selectedStockMeta?.reason && <p>{selectedStockMeta.reason}</p>}
          </aside>
        </>
      )}
    </section>
  );
}
