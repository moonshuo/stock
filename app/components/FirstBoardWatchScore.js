"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, AlertTriangle, Sparkles, Filter } from "lucide-react";

const DIM_META = [
  { key: "position", label: "低位安全", max: 25, color: "#0284c7" },
  { key: "volume", label: "先期量能", max: 25, color: "#7c3aed" },
  { key: "pattern", label: "形态匹配", max: 25, color: "#dc2626" },
  { key: "quality", label: "首板质量", max: 15, color: "#059669" },
  { key: "sector", label: "板块助攻", max: 10, color: "#d97706" },
];

function fmt(val, digits = 2, suffix = "") {
  return Number.isFinite(Number(val)) ? `${Number(val).toFixed(digits)}${suffix}` : "-";
}

function ScoreCard({ item, onSelectStock }) {
  const isA = item.grade === "A";
  const isB = item.grade === "B";
  const badgeStyle = isA
    ? { bg: "#fef2f2", fg: "#b91c1c", border: "#fca5a5" }
    : isB
      ? { bg: "#fffbeb", fg: "#b45309", border: "#fcd34d" }
      : { bg: "#f8fafc", fg: "#475569", border: "#cbd5e1" };
  const patternStyle = item.patternType === "B"
    ? { bg: "#ede9fe", fg: "#6d28d9", border: "#c4b5fd" }
    : { bg: "#e0f2fe", fg: "#0369a1", border: "#7dd3fc" };

  return (
    <div
      style={{
        background: "#fff",
        border: `1px solid ${isA ? "#fecaca" : "#e2e8f0"}`,
        borderRadius: 12,
        padding: "14px 16px",
        display: "grid",
        gap: 10,
      }}
    >
      {/* Header row */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minWidth: 52,
              padding: "4px 10px",
              borderRadius: 8,
              background: badgeStyle.bg,
              color: badgeStyle.fg,
              border: `1px solid ${badgeStyle.border}`,
              fontSize: 18,
              fontWeight: 800,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {item.totalScore}
          </span>
          <div style={{ display: "grid", gap: 2 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                onClick={() => onSelectStock?.({
                  code: item.code,
                  name: item.name,
                  price: item.metrics?.close,
                  changePct: item.metrics?.pct,
                  amountYi: item.amountYi,
                  limitType: "10cm",
                  sectorHint: item.sectorHint,
                })}
                title="点击查看历史日 K 线"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  margin: 0,
                  fontSize: 16,
                  fontWeight: 700,
                  color: "#0f172a",
                  cursor: "pointer",
                  textDecoration: "underline",
                  textDecorationColor: "#cbd5e1",
                  textUnderlineOffset: 3,
                }}
              >
                {item.name}
              </button>
              <span style={{ fontFamily: "monospace", fontSize: 12.5, color: "#64748b" }}>{item.code}</span>
              <span style={{ padding: "2px 8px", borderRadius: 999, background: patternStyle.bg, color: patternStyle.fg, border: `1px solid ${patternStyle.border}`, fontSize: 11.5, fontWeight: 600 }}>
                {item.patternLabel}
              </span>
              {item.topics?.map((t) => (
                <span key={t} style={{ padding: "1px 7px", borderRadius: 999, background: "#f1f5f9", color: "#334155", fontSize: 11.5 }}>
                  {t}
                </span>
              ))}
              {!item.topics?.length && item.sectorHint && (
                <span style={{ padding: "1px 7px", borderRadius: 999, background: "#f8fafc", color: "#64748b", border: "1px solid #e2e8f0", fontSize: 11.5 }}>
                  {item.sectorHint}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: "#475569" }}>
              {item.patternDetail}
              {item.dimensions?.sector?.label && item.dimensions.sector.label !== "独立首板"
                ? ` · ${item.dimensions.sector.label}`
                : " · 独立首板"}
            </div>
          </div>
        </div>

        {/* Key metrics */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12, color: "#334155", fontVariantNumeric: "tabular-nums" }}>
          <span>市值 <b>{fmt(item.metrics?.circMvYi, 1, "亿")}</b></span>
          <span>换手 <b>{fmt(item.metrics?.turnoverPct, 2, "%")}</b></span>
          <span>5日量比 <b>{fmt(item.metrics?.volRatio5, 2, "x")}</b></span>
          <span>先期堆量 <b>{fmt(item.metrics?.volStepRatio, 2, "x")}</b></span>
          <span>距60低 <b>{fmt(item.metrics?.prevGainFromLow60, 1, "%")}</b></span>
        </div>
      </div>

      {/* 5-dimension bars */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
        {DIM_META.map((dim) => {
          const val = Number(item.dimensions?.[dim.key]?.score) || 0;
          const pct = Math.max(0, Math.min(100, (val / dim.max) * 100));
          return (
            <div key={dim.key} style={{ display: "grid", gap: 3 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#475569" }}>
                <span>{dim.label}</span>
                <b style={{ color: "#0f172a", fontVariantNumeric: "tabular-nums" }}>{val}/{dim.max}</b>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: "#f1f5f9", overflow: "hidden" }}>
                <div style={{ width: `${pct}%`, height: "100%", borderRadius: 999, background: dim.color }} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Penalties if any */}
      {item.penalties?.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <AlertTriangle size={13} color="#dc2626" />
          {item.penalties.map((p) => (
            <span
              key={p.key}
              style={{
                padding: "2px 8px",
                borderRadius: 6,
                background: "#fef2f2",
                color: "#b91c1c",
                border: "1px solid #fecaca",
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              {p.label} {p.points}分
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function FirstBoardWatchScore({ date, keyword = "", onSelectStock }) {
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showBelow, setShowBelow] = useState(false);
  const [showFiltered, setShowFiltered] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    fetch(`/api/first-board/watch-score${qs}`, { cache: "no-cache" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (!cancelled) setPayload(json);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "观察评分加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [date]);

  const kw = keyword.trim().toLowerCase();
  const matchKw = (item) => {
    if (!kw) return true;
    return [item.code, item.name, item.patternLabel, item.patternDetail, item.sectorHint, ...(item.topics || [])]
      .some((v) => String(v || "").toLowerCase().includes(kw));
  };

  if (loading) {
    return (
      <div style={{ padding: 36, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8" }}>
        正在计算主板首板观察评分（聚合近 65 日日线与流通市值）…
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" style={{ padding: 16, borderRadius: 12, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 13 }}>
        {error}
      </div>
    );
  }

  const gradeA = (payload?.gradeA || []).filter(matchKw);
  const gradeB = (payload?.gradeB || []).filter(matchKw);
  const below = (payload?.belowThreshold || []).filter(matchKw);
  const filtered = (payload?.filteredOut || []).filter(matchKw);
  const s = payload?.summary || {};

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {/* Summary bar */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        {[
          { label: "A级重点观察 (≥80分)", value: s.gradeACount ?? 0, fg: "#b91c1c", bg: "#fef2f2", bd: "#fecaca" },
          { label: "B级备选观察 (65~79分)", value: s.gradeBCount ?? 0, fg: "#b45309", bg: "#fffbeb", bd: "#fde68a" },
          { label: "主板首板总数", value: s.mainBoardFirstBoardCount ?? 0, fg: "#0f172a", bg: "#fff", bd: "#e2e8f0" },
          { label: "未入选 / 门槛过滤", value: `${s.belowThresholdCount ?? 0} / ${s.filteredOutCount ?? 0}`, fg: "#475569", bg: "#f8fafc", bd: "#e2e8f0" },
        ].map((card) => (
          <div key={card.label} style={{ padding: "12px 14px", borderRadius: 10, background: card.bg, border: `1px solid ${card.bd}` }}>
            <div style={{ fontSize: 12, color: "#64748b" }}>{card.label}</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: card.fg, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>{card.value}</div>
          </div>
        ))}
      </div>

      {/* Rules banner */}
      <div style={{ padding: "8px 12px", borderRadius: 8, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 12, color: "#475569" }}>
        观察评分 V{payload?.version} · 规则：<b>仅主板 10cm</b> · 流通市值 <b>30~300 亿</b> · 权重：低位 25 / 先期量能 25 / 形态 25（形态B首板蓄势优先）/ 首板质量 15 / 板块助攻 10 · <i>未启用高位加速股硬排除，暂未接入买入评分</i> · 点击股票名查看日 K 线
      </div>

      {/* Grade A */}
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 700, color: "#b91c1c" }}>
          <Sparkles size={16} />
          A 级重点观察（{gradeA.length} 只 · ≥80 分）
        </div>
        {gradeA.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 10, border: "1px solid #e2e8f0", fontSize: 13 }}>
            当日暂无 A 级重点观察标的。
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {gradeA.map((item) => <ScoreCard key={item.code} item={item} onSelectStock={onSelectStock} />)}
          </div>
        )}
      </div>

      {/* Grade B */}
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: "#b45309" }}>
          B 级备选观察（{gradeB.length} 只 · 65~79 分）
        </div>
        {gradeB.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "#64748b", background: "#fff", borderRadius: 10, border: "1px solid #e2e8f0", fontSize: 13 }}>
            当日暂无 B 级备选观察标的。
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {gradeB.map((item) => <ScoreCard key={item.code} item={item} onSelectStock={onSelectStock} />)}
          </div>
        )}
      </div>

      {/* Collapsible below threshold */}
      <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, overflow: "hidden" }}>
        <button
          type="button"
          onClick={() => setShowBelow((v) => !v)}
          style={{ width: "100%", padding: "10px 14px", border: "none", background: "#f8fafc", display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, color: "#334155", cursor: "pointer" }}
        >
          {showBelow ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          65 分以下主板首板（{below.length} 只）
        </button>
        {showBelow && (
          <div style={{ padding: 12, display: "grid", gap: 10 }}>
            {below.length === 0 ? <div style={{ color: "#64748b", fontSize: 12.5 }}>无</div> : below.map((item) => <ScoreCard key={item.code} item={item} onSelectStock={onSelectStock} />)}
          </div>
        )}
      </div>

      {/* Collapsible filtered out */}
      <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, overflow: "hidden" }}>
        <button
          type="button"
          onClick={() => setShowFiltered((v) => !v)}
          style={{ width: "100%", padding: "10px 14px", border: "none", background: "#f8fafc", display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, color: "#64748b", cursor: "pointer" }}
        >
          {showFiltered ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <Filter size={13} />
          未通过硬性门槛（{filtered.length} 只）
        </button>
        {showFiltered && (
          <div style={{ padding: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
            {filtered.length === 0 ? <div style={{ color: "#64748b", fontSize: 12.5 }}>无</div> : filtered.map((item) => (
              <span key={item.code} style={{ padding: "4px 9px", borderRadius: 7, background: "#f1f5f9", color: "#475569", fontSize: 12 }}>
                <b>{item.name}</b> ({item.code}) · {item.filterReason}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
