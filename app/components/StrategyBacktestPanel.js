"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Play, RefreshCw, TrendingUp, X } from "lucide-react";
import { StockDays } from "./TopicQuotes";

function fmtMoney(v, digits = 2) {
  if (!Number.isFinite(Number(v))) return "-";
  return `¥${Number(v).toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtSignedMoney(v) {
  if (!Number.isFinite(Number(v))) return "-";
  const n = Number(v);
  const absStr = Math.abs(n).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${n > 0 ? "+" : n < 0 ? "-" : ""}¥${absStr}`;
}

function fmtPct(v) {
  if (!Number.isFinite(Number(v))) return "-";
  const n = Number(v);
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtNum(v, digits = 2) {
  return Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : "-";
}

function timeBadgeStyle(t, dataGranularity) {
  const hhmm = String(t || "");
  if (hhmm === "09:25") {
    return { background: "#f1f5f9", color: "#334155", border: "1px solid #cbd5e1" };
  }
  if (hhmm === "15:00" || hhmm === "14:30" || dataGranularity === "daily") {
    return { background: "#fffbeb", color: "#b45309", border: "1px solid #fcd34d" };
  }
  return { background: "#eff6ff", color: "#1d4ed8", border: "1px solid #93c5fd" };
}

function pnlColor(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "#475569";
  return n > 0 ? "#dc2626" : "#15803d";
}

function shiftDateDays(dateStr, deltaDays) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return dateStr;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function EquityCurveChart({ curve = [], initialCapital = 100000 }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!Array.isArray(curve) || curve.length === 0) {
    return (
      <div style={{ padding: 28, textAlign: "center", color: "#94a3b8", fontSize: 13 }}>
        暂无资金曲线数据
      </div>
    );
  }

  const W = 900;
  const H = 220;
  const PAD = { top: 20, right: 20, bottom: 28, left: 68 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const values = curve.map((p) => Number(p.totalEquity) || initialCapital);
  let minVal = Math.min(initialCapital, ...values);
  let maxVal = Math.max(initialCapital, ...values);
  if (maxVal === minVal) {
    maxVal += Math.max(1000, initialCapital * 0.02);
    minVal -= Math.max(1000, initialCapital * 0.02);
  } else {
    const pad = (maxVal - minVal) * 0.12;
    maxVal += pad;
    minVal -= pad;
  }

  const xOf = (i) =>
    curve.length === 1 ? PAD.left + plotW / 2 : PAD.left + (i / (curve.length - 1)) * plotW;
  const yOf = (v) => PAD.top + plotH - ((v - minVal) / (maxVal - minVal)) * plotH;

  const baseY = yOf(initialCapital);
  const pointsStr = curve.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.totalEquity).toFixed(1)}`).join(" ");
  const areaStr = `${xOf(0).toFixed(1)},${baseY.toFixed(1)} ${pointsStr} ${xOf(curve.length - 1).toFixed(1)},${baseY.toFixed(1)}`;
  const finalVal = values[values.length - 1];
  const lineColor = finalVal >= initialCapital ? "#dc2626" : "#15803d";
  const fillColor = finalVal >= initialCapital ? "rgba(220,38,38,0.10)" : "rgba(21,128,61,0.10)";

  const yTicks = [minVal, (minVal + maxVal) / 2, maxVal];
  const activePoint = hoverIdx !== null && curve[hoverIdx] ? curve[hoverIdx] : curve[curve.length - 1];
  const activeIdx = hoverIdx !== null && curve[hoverIdx] ? hoverIdx : curve.length - 1;

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 12.5, color: "#475569" }}>
        <span>
          <b style={{ color: "#0f172a" }}>{activePoint.date}</b>　总资产{" "}
          <b style={{ color: "#0f172a" }}>{fmtMoney(activePoint.totalEquity)}</b>　累计{" "}
          <b style={{ color: pnlColor(activePoint.cumReturnPct) }}>{fmtPct(activePoint.cumReturnPct)}</b>　回撤{" "}
          <b style={{ color: "#15803d" }}>{fmtPct(activePoint.drawdownPct)}</b>
        </span>
        <span style={{ fontSize: 12, color: "#64748b" }}>
          当日买 {activePoint.buyCount} / 卖 {activePoint.sellCount} · 收盘持仓 {activePoint.holdingsCount} 只 · 可用 {fmtMoney(activePoint.cash, 0)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block", background: "#fcfdff", borderRadius: 8, border: "1px solid #e2e8f0" }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {yTicks.map((tv, idx) => (
          <g key={idx}>
            <line x1={PAD.left} y1={yOf(tv)} x2={W - PAD.right} y2={yOf(tv)} stroke="#eef2f6" strokeWidth="1" />
            <text x={PAD.left - 8} y={yOf(tv) + 4} textAnchor="end" fontSize="11" fill="#64748b">
              {(tv / 10000).toFixed(2)}万
            </text>
          </g>
        ))}

        {/* Baseline */}
        <line x1={PAD.left} y1={baseY} x2={W - PAD.right} y2={baseY} stroke="#94a3b8" strokeDasharray="4 4" strokeWidth="1.2" />

        {/* Area & Line */}
        <polygon points={areaStr} fill={fillColor} />
        <polyline points={pointsStr} fill="none" stroke={lineColor} strokeWidth="2.2" strokeLinejoin="round" />

        {/* X axis labels */}
        <text x={PAD.left} y={H - 8} fontSize="11" fill="#64748b" textAnchor="start">
          {curve[0].date}
        </text>
        {curve.length > 2 && (
          <text x={PAD.left + plotW / 2} y={H - 8} fontSize="11" fill="#64748b" textAnchor="middle">
            {curve[Math.floor(curve.length / 2)].date}
          </text>
        )}
        <text x={W - PAD.right} y={H - 8} fontSize="11" fill="#64748b" textAnchor="end">
          {curve[curve.length - 1].date}
        </text>

        {/* Active dot */}
        <line x1={xOf(activeIdx)} y1={PAD.top} x2={xOf(activeIdx)} y2={H - PAD.bottom} stroke="#cbd5e1" strokeDasharray="3 3" strokeWidth="1" />
        <circle cx={xOf(activeIdx)} cy={yOf(activePoint.totalEquity)} r="4" fill={lineColor} stroke="#fff" strokeWidth="1.5" />

        {/* Hover capture columns */}
        {curve.map((p, i) => {
          const stepW = curve.length === 1 ? plotW : plotW / (curve.length - 1);
          return (
            <rect
              key={p.date}
              x={xOf(i) - stepW / 2}
              y={PAD.top}
              width={stepW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>
    </div>
  );
}

export default function StrategyBacktestPanel({ stocks = [], onExit }) {
  const [startDate, setStartDate] = useState("2026-12-01");
  const [endDate, setEndDate] = useState("2026-12-31");
  const [initialCapital, setInitialCapital] = useState("100000");
  const [positionFraction, setPositionFraction] = useState("0.25");
  const [minGrade, setMinGrade] = useState("S");
  const [feeRateWan, setFeeRateWan] = useState("1"); // 万1 = 0.0001

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState("daily"); // daily | trades
  const [onlyTradeDays, setOnlyTradeDays] = useState(true);
  const [sortBy, setSortBy] = useState("sellDateDesc");
  const [selectedStock, setSelectedStock] = useState(null);

  async function runBacktest(overrides = {}) {
    const sDate = overrides.startDate ?? startDate;
    const eDate = overrides.endDate ?? endDate;
    const cap = Number(overrides.initialCapital ?? initialCapital) || 100000;
    const frac = Number(overrides.positionFraction ?? positionFraction) || 0.25;
    const grade = overrides.minGrade ?? minGrade;
    const fee = Math.max(0, (Number(overrides.feeRateWan ?? feeRateWan) || 0) / 10000);

    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({
        startDate: sDate,
        endDate: eDate,
        initialCapital: String(cap),
        positionFraction: String(frac),
        minGrade: grade,
        feeRate: String(fee),
      });
      const res = await fetch(`/api/strategy-backtest?${qs.toString()}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setData(json);
    } catch (err) {
      setError(err.message || "回测运行失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    runBacktest();
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape" && selectedStock) setSelectedStock(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedStock]);

  function applyPreset(presetKey) {
    const maxD = data?.availableMaxDate || "2026-12-31";
    let s = startDate;
    let e = maxD;
    if (presetKey === "15d") s = shiftDateDays(maxD, -22);
    else if (presetKey === "1m") s = shiftDateDays(maxD, -31);
    else if (presetKey === "dec2026") {
      s = "2026-12-01";
      e = "2026-12-31";
    } else if (presetKey === "3m") s = shiftDateDays(maxD, -92);
    setStartDate(s);
    setEndDate(e);
    runBacktest({ startDate: s, endDate: e });
  }

  const visibleDays = useMemo(() => {
    const logs = data?.dailyLogs || [];
    const filtered = onlyTradeDays
      ? logs.filter((d) => (d.buyEvents?.length || 0) > 0 || (d.sellEvents?.length || 0) > 0 || (d.skippedBuys?.length || 0) > 0)
      : logs;
    return [...filtered].reverse();
  }, [data, onlyTradeDays]);

  const sortedTrades = useMemo(() => {
    const list = [...(data?.trades || [])];
    if (sortBy === "pnlDesc") list.sort((a, b) => (b.netPnl || 0) - (a.netPnl || 0));
    else if (sortBy === "pnlAsc") list.sort((a, b) => (a.netPnl || 0) - (b.netPnl || 0));
    else if (sortBy === "pctDesc") list.sort((a, b) => (b.netPnlPct || 0) - (a.netPnlPct || 0));
    else list.sort((a, b) => b.sellDate.localeCompare(a.sellDate) || String(b.time).localeCompare(String(a.time)));
    return list;
  }, [data, sortBy]);

  const summary = data?.summary || null;

  return (
    <main style={{ minHeight: "100vh", background: "#f4f6f9", padding: "16px 20px 48px" }}>
      <div style={{ maxWidth: 1320, margin: "0 auto", display: "grid", gap: 14 }}>
        {/* Header & Parameters */}
        <header style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 18px", display: "grid", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              {onExit && (
                <button
                  type="button"
                  onClick={onExit}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "6px 10px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#f8fafc", color: "#334155", fontSize: 13, cursor: "pointer" }}
                >
                  <ArrowLeft size={14} /> 返回
                </button>
              )}
              <div>
                <h1 style={{ margin: 0, fontSize: 19, color: "#0f172a", display: "flex", alignItems: "center", gap: 8 }}>
                  <TrendingUp size={20} color="#dc2626" />
                  买卖整合策略回测 · 一进二 S 级 × 盘中 v2.0 卖出纪律
                </h1>
                <p style={{ margin: "4px 0 0", fontSize: 13, color: "#475569" }}>
                  默认 10 万本金 · 1/4 仓位（100 股取整）· 双边万1手续费 · 严格 A 股 T+1 · 高相关主业池跨月复用 · 纯炒作蹭概念股按发生日期严格隔离（零未来泄漏）
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { key: "15d", label: "近15日" },
                { key: "1m", label: "近1月" },
                { key: "dec2026", label: "12月整月" },
                { key: "3m", label: "近3月" },
              ].map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => applyPreset(p.key)}
                  disabled={loading}
                  style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#f8fafc", color: "#334155", fontSize: 12.5, cursor: "pointer" }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end", paddingTop: 10, borderTop: "1px solid #eef2f6", fontSize: 12.5 }}>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>开始日期</span>
              <input type="date" value={startDate} min={data?.availableMinDate || ""} max={data?.availableMaxDate || ""} onChange={(e) => setStartDate(e.target.value)} style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }} />
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>结束日期</span>
              <input type="date" value={endDate} min={data?.availableMinDate || ""} max={data?.availableMaxDate || ""} onChange={(e) => setEndDate(e.target.value)} style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }} />
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>初始资金 (元)</span>
              <input type="number" step="10000" min="10000" value={initialCapital} onChange={(e) => setInitialCapital(e.target.value)} style={{ width: 105, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }} />
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>单笔仓位</span>
              <select value={positionFraction} onChange={(e) => setPositionFraction(e.target.value)} style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                <option value="0.25">1/4 仓位</option>
                <option value="0.3333">1/3 仓位</option>
                <option value="0.5">1/2 仓位</option>
              </select>
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>买入等级</span>
              <select value={minGrade} onChange={(e) => setMinGrade(e.target.value)} style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                <option value="S">仅 S 级（≥80分）</option>
                <option value="A">S + A 级（≥68分）</option>
              </select>
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span style={{ color: "#64748b" }}>费率 (万分之)</span>
              <input type="number" step="0.5" min="0" value={feeRateWan} onChange={(e) => setFeeRateWan(e.target.value)} style={{ width: 78, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }} />
            </label>
            <button
              type="button"
              onClick={() => runBacktest()}
              disabled={loading}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 16px", borderRadius: 8, border: "none", background: loading ? "#94a3b8" : "#0f172a", color: "#fff", fontWeight: 600, fontSize: 13, cursor: loading ? "default" : "pointer" }}
            >
              {loading ? <RefreshCw size={14} /> : <Play size={14} />}
              {loading ? "回测计算中…" : "运行回测"}
            </button>
          </div>
          {(data?.aiAutoSummary?.newlyClassifiedCount > 0 || data?.aiAutoSummary?.syncedConceptCount > 0) && (
            <div style={{ fontSize: 12, color: "#1d4ed8", background: "#eff6ff", border: "1px solid #bfdbfe", padding: "6px 10px", borderRadius: 6 }}>
              本次回测已自动 AI 归类 <b>{data.aiAutoSummary.newlyClassifiedCount || 0}</b> 只首板股、同步 <b>{data.aiAutoSummary.syncedConceptCount || 0}</b> 个高相关概念池（高相关主业股与概念池跨月复用；纯炒作蹭概念股仅在发生窗口内临时重放，绝不污染实盘库）。
            </div>
          )}
          {data?.aiAutoSummary?.quotaWarning?.message && (
            <div style={{ fontSize: 12, color: "#b45309", background: "#fffbeb", border: "1px solid #fcd34d", padding: "6px 10px", borderRadius: 6 }}>
              {data.aiAutoSummary.quotaWarning.message}
            </div>
          )}
          {data?.clamped && (
            <div style={{ fontSize: 12, color: "#b45309", background: "#fffbeb", border: "1px solid #fcd34d", padding: "6px 10px", borderRadius: 6 }}>
              所选区间超过上限 {data.maxTradingDays} 个交易日，已自动截取为 {data.startDate} ~ {data.endDate}。
            </div>
          )}
        </header>

        {error && (
          <div role="alert" style={{ padding: "10px 14px", borderRadius: 10, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 13 }}>
            {error}
          </div>
        )}

        {/* KPI Cards */}
        {summary && (
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            <div style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12, color: "#64748b" }}>期末总资产 / 总盈亏</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginTop: 4 }}>{fmtMoney(summary.finalEquity)}</div>
              <div style={{ fontSize: 13, fontWeight: 600, color: pnlColor(summary.totalPnl), marginTop: 2 }}>
                {fmtSignedMoney(summary.totalPnl)}（{fmtPct(summary.totalReturnPct)}）
              </div>
            </div>
            <div style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12, color: "#64748b" }}>区间最大回撤</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: "#15803d", marginTop: 4 }}>{fmtPct(summary.maxDrawdownPct)}</div>
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
                回测 {data.days} 个交易日（{data.startDate} ~ {data.endDate}）
              </div>
            </div>
            <div style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12, color: "#64748b" }}>胜率 / 盈亏比</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginTop: 4 }}>
                {summary.winRatePct != null ? `${summary.winRatePct}%` : "-"}
                <span style={{ fontSize: 14, color: "#64748b", fontWeight: 500, marginLeft: 8 }}>
                  盈亏比 {summary.profitFactor != null ? summary.profitFactor : "-"}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
                胜 {summary.winCount}（均 {fmtPct(summary.avgWinPct)}） / 负 {summary.lossCount}（均 {fmtPct(summary.avgLossPct)}）
              </div>
            </div>
            <div style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12, color: "#64748b" }}>交易笔数 / 累计手续费</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginTop: 4 }}>
                买 {summary.totalBuyCount} / 卖 {summary.totalSellCount}
              </div>
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
                手续费 {fmtMoney(summary.totalFees)} · 5m分时 {summary.intraday5mSellCount} 笔 / 日线 {summary.dailyFallbackSellCount} 笔
              </div>
            </div>
          </section>
        )}

        {/* Equity Curve */}
        {data && (
          <section style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px" }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: "#0f172a", marginBottom: 8 }}>资金净值曲线</div>
            <EquityCurveChart curve={data.equityCurve} initialCapital={data.config?.initialCapital || 100000} />
          </section>
        )}

        {/* Detail Tabs */}
        {data && (
          <section style={{ background: "#fff", border: "1px solid #d8e0e8", borderRadius: 12, padding: "14px 16px", display: "grid", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, borderBottom: "1px solid #eef2f6", paddingBottom: 10 }}>
              <div style={{ display: "flex", gap: 8 }}>
                {[
                  { key: "daily", label: `每日买卖明细（${data.days}日）` },
                  { key: "trades", label: `全部成交汇总表（${data.trades?.length || 0}笔卖出 / ${data.openPositions?.length || 0}持仓）` },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setActiveTab(t.key)}
                    style={{
                      padding: "6px 12px",
                      borderRadius: 7,
                      border: activeTab === t.key ? "1.5px solid #0f172a" : "1px solid #cbd5e1",
                      background: activeTab === t.key ? "#0f172a" : "#fff",
                      color: activeTab === t.key ? "#fff" : "#334155",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {activeTab === "daily" ? (
                <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, color: "#475569", cursor: "pointer" }}>
                  <input type="checkbox" checked={onlyTradeDays} onChange={(e) => setOnlyTradeDays(e.target.checked)} />
                  仅看有交易日
                </label>
              ) : (
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12.5 }}>
                  <option value="sellDateDesc">按卖出时间倒序</option>
                  <option value="pnlDesc">按盈利金额降序</option>
                  <option value="pnlAsc">按亏损金额升序</option>
                  <option value="pctDesc">按收益率降序</option>
                </select>
              )}
            </div>

            {activeTab === "daily" ? (
              visibleDays.length === 0 ? (
                <div style={{ padding: 36, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                  所选区间内无符合条件的买卖交易（可尝试切换「S + A 级」或扩大日期范围）。
                </div>
              ) : (
                <div style={{ display: "grid", gap: 12 }}>
                  {visibleDays.map((day) => (
                    <article key={day.date} style={{ border: "1px solid #e2e8f0", borderRadius: 10, overflow: "hidden" }}>
                      <div style={{ padding: "9px 14px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 13 }}>
                        <div style={{ fontWeight: 700, color: "#0f172a" }}>
                          {day.date}
                          <span style={{ fontWeight: 400, color: "#64748b", fontSize: 12, marginLeft: 10 }}>
                            买 {day.buyEvents?.length || 0} 笔 · 卖 {day.sellEvents?.length || 0} 笔
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 14, fontSize: 12.5, flexWrap: "wrap" }}>
                          <span>当日盈亏 <b style={{ color: pnlColor(day.dayPnl) }}>{fmtSignedMoney(day.dayPnl)}</b></span>
                          <span>总资产 <b>{fmtMoney(day.totalEquity)}</b></span>
                          <span>可用 <b>{fmtMoney(day.cash, 0)}</b></span>
                          <span>累计 <b style={{ color: pnlColor(day.cumReturnPct) }}>{fmtPct(day.cumReturnPct)}</b></span>
                        </div>
                      </div>

                      <div style={{ padding: "10px 14px", display: "grid", gap: 8 }}>
                        {/* Buys */}
                        {(day.buyEvents || []).map((b, i) => (
                          <div key={`b-${i}`} style={{ padding: "8px 10px", borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", fontSize: 12.5, display: "grid", gap: 4 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                              <div>
                                <span style={{ padding: "1px 6px", borderRadius: 4, background: "#dc2626", color: "#fff", fontSize: 11, fontWeight: 600, marginRight: 6 }}>买入 {b.time}</span>
                                <button type="button" onClick={() => setSelectedStock({ code: b.code, name: b.name, price: b.price })} style={{ background: "none", border: "none", padding: 0, fontWeight: 700, fontSize: 13.5, color: "#0f172a", cursor: "pointer", textDecoration: "underline", textDecorationColor: "#fca5a5" }}>
                                  {b.name}
                                </button>
                                <span style={{ fontFamily: "monospace", fontSize: 12, color: "#64748b", marginLeft: 4 }}>{b.code}</span>
                                <span style={{ marginLeft: 8, padding: "1px 6px", borderRadius: 4, background: "#fff", border: "1px solid #fca5a5", color: "#b91c1c", fontSize: 11.5, fontWeight: 600 }}>
                                  {b.grade}级 {b.totalScore}分 · {b.gradeLabel}
                                </span>
                              </div>
                              <div style={{ color: "#334155" }}>
                                买价 <b>{fmtNum(b.price)}</b> × <b>{b.shares}</b> 股 = <b>{fmtMoney(b.amount, 0)}</b>
                                <span style={{ color: "#64748b", fontSize: 11.5 }}>（手续费 {fmtMoney(b.fee)}）</span>
                              </div>
                            </div>
                            <div style={{ color: "#475569", fontSize: 12, lineHeight: 1.5 }}>
                              <b>买入理由：</b>竞价 {fmtPct(b.openPct)} ｜ 空头弱转强 {b.bearScore} 分{b.bearDetail ? `（${b.bearDetail}）` : ""} ｜ 多头共振 {b.bullScore} 分{b.bullDetail ? `（${b.bullDetail}）` : ""} ｜ 自身 {b.selfScore} 分 ｜ 观察底子 {b.watchBaseScore} 分
                              {(b.topics || []).length > 0 && <span style={{ marginLeft: 8, color: "#1d4ed8" }}>题材：{b.topics.slice(0, 3).join("、")}</span>}
                            </div>
                          </div>
                        ))}

                        {/* Sells */}
                        {(day.sellEvents || []).map((s, i) => (
                          <div key={`s-${i}`} style={{ padding: "8px 10px", borderRadius: 8, background: s.netPnl >= 0 ? "#fff7ed" : "#f0fdf4", border: `1px solid ${s.netPnl >= 0 ? "#fed7aa" : "#bbf7d0"}`, fontSize: 12.5, display: "grid", gap: 4 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                              <div>
                                <span style={{ padding: "1px 6px", borderRadius: 4, background: s.sellType === "首次衰竭减仓" ? "#d97706" : "#0f172a", color: "#fff", fontSize: 11, fontWeight: 600, marginRight: 6 }}>
                                  {s.sellType}
                                </span>
                                <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 11.5, fontWeight: 700, marginRight: 6, fontFamily: "monospace", ...timeBadgeStyle(s.time, s.dataGranularity) }}>
                                  {s.time}
                                </span>
                                <button type="button" onClick={() => setSelectedStock({ code: s.code, name: s.name, price: s.price })} style={{ background: "none", border: "none", padding: 0, fontWeight: 700, fontSize: 13.5, color: "#0f172a", cursor: "pointer", textDecoration: "underline", textDecorationColor: "#cbd5e1" }}>
                                  {s.name}
                                </button>
                                <span style={{ fontFamily: "monospace", fontSize: 12, color: "#64748b", marginLeft: 4 }}>{s.code}</span>
                                <span style={{ marginLeft: 8, padding: "1px 5px", borderRadius: 4, background: "#fff", border: "1px solid #cbd5e1", fontSize: 11, color: "#475569" }}>
                                  {s.dataGranularity === "5m" ? "5m分时" : "日线回退"}
                                </span>
                              </div>
                              <div>
                                买 {fmtNum(s.buyPrice)} → 卖 <b>{fmtNum(s.price)}</b> × <b>{s.shares}</b> 股
                                <span style={{ marginLeft: 8, fontWeight: 700, color: pnlColor(s.netPnl) }}>
                                  净盈亏 {fmtSignedMoney(s.netPnl)}（{fmtPct(s.netPnlPct)}）
                                </span>
                                <span style={{ color: "#64748b", fontSize: 11.5 }}> · 费 {fmtMoney(s.fee)}</span>
                              </div>
                            </div>
                            <div style={{ color: "#334155", fontSize: 12, lineHeight: 1.5 }}>
                              <b>卖出原因：</b>{s.reasonSummary}
                              <span style={{ color: "#64748b", marginLeft: 8 }}>（买入日 {s.buyDate}，持仓 {s.holdingDays} 天）</span>
                            </div>
                          </div>
                        ))}

                        {/* Skipped buys */}
                        {(day.skippedBuys || []).map((sk, i) => (
                          <div key={`sk-${i}`} style={{ fontSize: 12, color: "#64748b", padding: "4px 8px", background: "#f8fafc", borderRadius: 6 }}>
                            跳过信号：{sk.name}({sk.code}) {sk.grade}级 {sk.totalScore}分 — {sk.reason}
                          </div>
                        ))}

                        {/* End holdings */}
                        {(day.endHoldings || []).length > 0 && (
                          <div style={{ fontSize: 12, color: "#475569", display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 4, borderTop: "1px dashed #e2e8f0" }}>
                            <span><b>收盘持仓：</b></span>
                            {day.endHoldings.map((h) => (
                              <span key={h.code} style={{ padding: "1px 7px", borderRadius: 4, background: "#f1f5f9" }}>
                                {h.name}({h.shares}股) 浮盈 <b style={{ color: pnlColor(h.unrealizedPnl) }}>{fmtSignedMoney(h.unrealizedPnl)} / {fmtPct(h.unrealizedPct)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )
            ) : (
              <div style={{ display: "grid", gap: 14, overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 960 }}>
                  <thead>
                    <tr style={{ background: "#f8fafc", borderBottom: "1px solid #cbd5e1", textAlign: "left", color: "#475569" }}>
                      <th style={{ padding: "8px 8px" }}>股票</th>
                      <th style={{ padding: "8px 6px" }}>买入日</th>
                      <th style={{ padding: "8px 6px" }}>卖出时间</th>
                      <th style={{ padding: "8px 6px" }}>类型</th>
                      <th style={{ padding: "8px 6px" }}>买价 → 卖价</th>
                      <th style={{ padding: "8px 6px" }}>股数</th>
                      <th style={{ padding: "8px 6px" }}>净盈亏(元 / %)</th>
                      <th style={{ padding: "8px 6px" }}>买入理由</th>
                      <th style={{ padding: "8px 6px" }}>卖出理由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedTrades.map((t, idx) => (
                      <tr key={idx} style={{ borderBottom: "1px solid #eef2f6", verticalAlign: "top" }}>
                        <td style={{ padding: "8px 8px", whiteSpace: "nowrap" }}>
                          <button type="button" onClick={() => setSelectedStock({ code: t.code, name: t.name, price: t.price })} style={{ background: "none", border: "none", padding: 0, fontWeight: 700, color: "#0f172a", cursor: "pointer", textDecoration: "underline", textDecorationColor: "#cbd5e1" }}>
                            {t.name}
                          </button>
                          <div style={{ fontFamily: "monospace", fontSize: 11, color: "#64748b" }}>{t.code}</div>
                        </td>
                        <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{t.buyDate}</td>
                        <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span>{t.sellDate}</span>
                            <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 11.5, fontWeight: 700, fontFamily: "monospace", ...timeBadgeStyle(t.time, t.dataGranularity) }}>
                              {t.time}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>{t.dataGranularity === "5m" ? "5m分时" : "日线回退"} · 持仓{t.holdingDays}天</div>
                        </td>
                        <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{t.sellType}</td>
                        <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{fmtNum(t.buyPrice)} → {fmtNum(t.price)}</td>
                        <td style={{ padding: "8px 6px" }}>{t.shares}</td>
                        <td style={{ padding: "8px 6px", whiteSpace: "nowrap", fontWeight: 700, color: pnlColor(t.netPnl) }}>
                          {fmtSignedMoney(t.netPnl)}
                          <div style={{ fontSize: 11.5 }}>{fmtPct(t.netPnlPct)}</div>
                        </td>
                        <td style={{ padding: "8px 6px", color: "#475569", maxWidth: 220 }}>{t.buyReasonSummary}</td>
                        <td style={{ padding: "8px 6px", color: "#334155", maxWidth: 280 }}>{t.reasonSummary}</td>
                      </tr>
                    ))}
                    {sortedTrades.length === 0 && (
                      <tr>
                        <td colSpan={9} style={{ padding: 28, textAlign: "center", color: "#64748b" }}>暂无已成交卖出记录</td>
                      </tr>
                    )}
                  </tbody>
                </table>

                {(data.openPositions || []).length > 0 && (
                  <div style={{ padding: "10px 12px", borderRadius: 8, background: "#f8fafc", border: "1px solid #cbd5e1", fontSize: 12.5 }}>
                    <b>期末未平仓持仓（{data.openPositions.length} 只）：</b>
                    <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
                      {data.openPositions.map((p) => (
                        <div key={p.code}>
                          <b>{p.name}</b> ({p.code}) · 买入日 {p.buyDate} · {p.shares} 股 · 成本 {fmtNum(p.costPrice)} → 现 {fmtNum(p.markPrice)} · 浮盈 <b style={{ color: pnlColor(p.unrealizedPnl) }}>{fmtSignedMoney(p.unrealizedPnl)}（{fmtPct(p.unrealizedPct)}）</b> · {p.buyReasonSummary}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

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
              <StockDays code={selectedStock.code} day={data?.endDate || ""} quote={selectedStock} />
            </div>
          </aside>
        </>
      )}
    </main>
  );
}
