"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  Filter,
  LayoutGrid,
  List,
  Info,
  LineChart,
  ArrowRight,
  ShieldCheck,
} from "lucide-react";
import "./firstBoardWatchScore.css";

const DIM_META = [
  { key: "position", label: "低位", max: 25 },
  { key: "volume", label: "量能", max: 25 },
  { key: "pattern", label: "形态", max: 25 },
  { key: "quality", label: "质量", max: 15 },
  { key: "sector", label: "板块", max: 10 },
];

const SORT_LABELS = {
  score: "按总分排序",
  pattern: "按形态分排序",
  volume: "按先期量能排序",
  circMv: "按流通市值(小→大)",
  turnover: "按换手率排序",
};

function fmt(val, digits = 2, suffix = "") {
  return Number.isFinite(Number(val)) ? `${Number(val).toFixed(digits)}${suffix}` : "-";
}

function dimTier(val, max) {
  const ratio = max > 0 ? val / max : 0;
  if (ratio >= 0.8) return "tier-high";
  if (ratio >= 0.6) return "tier-mid";
  return "tier-low";
}

function shortPatternLabel(item) {
  if (item.patternType === "B") {
    return item.patternLabel?.includes("双首板") ? "B · 双首板蓄势" : "B · 横盘再突破";
  }
  if (item.patternType === "A") return "A · 底部穿线";
  return "常规首板";
}

function toSelectPayload(item) {
  return {
    code: item.code,
    name: item.name,
    price: item.metrics?.close,
    changePct: item.metrics?.pct,
    amountYi: item.amountYi,
    limitType: "10cm",
    sectorHint: item.sectorHint,
  };
}

function toPeerSelectPayload(peer) {
  return {
    code: peer.code,
    name: peer.name,
    changePct: peer.pct,
  };
}

function unionScopeText(pool) {
  if (!pool?.groups?.length) return "暂无板块/题材归属";
  const labels = pool.groups.map((g) => g.label);
  const shown = labels.slice(0, 2).join(" + ");
  const more = labels.length > 2 ? ` 等${labels.length}类` : "";
  return `${shown}${more} · 并集 ${pool.poolSize ?? 0} 股 · ${pool.limitUpCount ?? 0}涨停`;
}

function ScoreCard({ item, selectedCode, onSelectStock, onOpenBullBear }) {
  const isA = item.grade === "A";
  const isB = item.grade === "B";
  const gradeCls = isA ? "is-a" : isB ? "is-b" : "is-c";
  const patternCls = item.patternType === "B" ? "is-b" : item.patternType === "A" ? "is-a" : "";
  const isSelected = selectedCode && selectedCode === item.code;
  const sectorLabel = item.dimensions?.sector?.label;
  const pool = item.sectorPool || null;
  const topBull = pool?.topBulls?.[0] || null;
  const topBear = pool?.topBears?.[0] || null;

  return (
    <article className={`fbws-card ${isSelected ? "is-selected" : ""}`}>
      <header className="fbws-card-head">
        <div className="fbws-card-left">
          <div className={`fbws-score-pill ${gradeCls}`}>
            <span className="fbws-score-num">{item.totalScore}</span>
            <span className="fbws-score-grade">{isA ? "A级" : isB ? "B级" : "C级"}</span>
          </div>
          <div className="fbws-identity">
            <div className="fbws-title-row">
              <button
                type="button"
                className="fbws-name-btn"
                onClick={() => onSelectStock?.(toSelectPayload(item))}
                title="点击查看历史日 K 线"
              >
                <span>{item.name}</span>
                <LineChart size={13} className="fbws-kline-hint" />
              </button>
              <span className="fbws-code">{item.code}</span>
            </div>
            <div className="fbws-tags-row">
              {item.topics?.slice(0, 3).map((t) => (
                <span key={t} className="fbws-tag">{t}</span>
              ))}
              {!item.topics?.length && item.sectorHint && (
                <span className="fbws-tag is-sector">{item.sectorHint}</span>
              )}
              {sectorLabel && sectorLabel !== "独立首板" && (
                <span className="fbws-tag is-sector">{sectorLabel}</span>
              )}
            </div>
          </div>
        </div>
        <span className={`fbws-pattern-badge ${patternCls}`} title={item.patternLabel}>
          {shortPatternLabel(item)}
        </span>
      </header>

      <div className="fbws-metrics">
        <div className="fbws-metric">
          <span className="fbws-metric-label">流通市值</span>
          <span className="fbws-metric-val">{fmt(item.metrics?.circMvYi, 1, "亿")}</span>
        </div>
        <div className="fbws-metric">
          <span className="fbws-metric-label">换手率</span>
          <span className="fbws-metric-val">{fmt(item.metrics?.turnoverPct, 2, "%")}</span>
        </div>
        <div className="fbws-metric">
          <span className="fbws-metric-label">5日量比</span>
          <span className="fbws-metric-val">{fmt(item.metrics?.volRatio5, 2, "x")}</span>
        </div>
        <div className="fbws-metric">
          <span className="fbws-metric-label">先期堆量</span>
          <span className="fbws-metric-val">{fmt(item.metrics?.volStepRatio, 2, "x")}</span>
        </div>
        <div className="fbws-metric">
          <span className="fbws-metric-label">距60日低</span>
          <span className="fbws-metric-val">{fmt(item.metrics?.prevGainFromLow60, 1, "%")}</span>
        </div>
      </div>

      <div className="fbws-dims">
        {DIM_META.map((dim) => {
          const val = Number(item.dimensions?.[dim.key]?.score) || 0;
          const pct = Math.max(0, Math.min(100, (val / dim.max) * 100));
          return (
            <div key={dim.key} className="fbws-dim">
              <div className="fbws-dim-top">
                <span>{dim.label}</span>
                <b>{val}/{dim.max}</b>
              </div>
              <div className="fbws-dim-track">
                <div className={`fbws-dim-fill ${dimTier(val, dim.max)}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>

      {pool && (
        <div className="fbws-pool-box">
          <div className="fbws-pool-head">
            <span className="fbws-pool-scope" title={pool.groups?.map((g) => g.label).join(" + ")}>
              {unionScopeText(pool)}
            </span>
            {typeof onOpenBullBear === "function" && (
              <button
                type="button"
                className="fbws-pool-link"
                onClick={() => onOpenBullBear(item.code)}
              >
                完整多空 <ArrowRight size={11} />
              </button>
            )}
          </div>
          <div className="fbws-pool-chips">
            {topBull ? (
              <button
                type="button"
                className="fbws-bb-chip is-bull"
                onClick={() => onSelectStock?.(toPeerSelectPayload(topBull))}
                title={`点击查看 ${topBull.name} 日 K 线`}
              >
                <span className="fbws-bb-role">多</span>
                <b>{topBull.name}</b>
                <span className="fbws-bb-score">{topBull.score}分</span>
                {topBull.sealTime ? (
                  <span className="fbws-bb-meta">{topBull.sealTime.slice(0, 5)}</span>
                ) : Number.isFinite(topBull.pct) ? (
                  <span className="fbws-bb-meta">+{topBull.pct.toFixed(1)}%</span>
                ) : null}
                {pool.bullCount > 1 && <span className="fbws-bb-more">+{pool.bullCount - 1}</span>}
              </button>
            ) : (
              <span className="fbws-bb-empty">无显著多头</span>
            )}

            {topBear ? (
              <button
                type="button"
                className="fbws-bb-chip is-bear"
                onClick={() => onSelectStock?.(toPeerSelectPayload(topBear))}
                title={`点击查看 ${topBear.name} 日 K 线`}
              >
                <span className="fbws-bb-role">空</span>
                <b>{topBear.name}</b>
                <span className="fbws-bb-score">{topBear.score}分</span>
                {topBear.tags?.[0] && <span className="fbws-bb-meta">{topBear.tags[0]}</span>}
                {pool.bearCount > 1 && <span className="fbws-bb-more">+{pool.bearCount - 1}</span>}
              </button>
            ) : (
              <span className="fbws-bb-safe">
                <ShieldCheck size={12} /> 无显著空头压制
              </span>
            )}
          </div>
        </div>
      )}

      <footer className="fbws-card-foot">
        <span className="fbws-diag">
          {item.patternDetail || item.patternLabel}
          {sectorLabel === "独立首板" ? " · 独立首板" : ""}
        </span>
        {item.penalties?.length > 0 && (
          <div className="fbws-penalties">
            {item.penalties.map((p) => (
              <span key={p.key} className="fbws-penalty">
                <AlertTriangle size={11} />
                {p.label} {p.points}
              </span>
            ))}
          </div>
        )}
      </footer>
    </article>
  );
}

function ScoreTable({ items, selectedCode, onSelectStock, onOpenBullBear }) {
  return (
    <div className="fbws-table-wrap">
      <table className="fbws-table">
        <thead>
          <tr>
            <th className="center">#</th>
            <th className="center">总分</th>
            <th className="left">股票 / 题材</th>
            <th className="center">识别形态</th>
            <th>流通市值</th>
            <th>换手率</th>
            <th>5日量比</th>
            <th>先期堆量</th>
            <th>距60低</th>
            <th className="center">低 / 量 / 形 / 质 / 板</th>
            <th className="left">并集多空</th>
            <th className="left">扣分预警</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => {
            const gradeCls = item.grade === "A" ? "is-a" : item.grade === "B" ? "is-b" : "is-c";
            const patternCls = item.patternType === "B" ? "is-b" : item.patternType === "A" ? "is-a" : "";
            const isSelected = selectedCode && selectedCode === item.code;
            const d = item.dimensions || {};
            const pool = item.sectorPool;
            const topBull = pool?.topBulls?.[0];
            const topBear = pool?.topBears?.[0];
            return (
              <tr
                key={item.code}
                className={isSelected ? "is-selected" : ""}
                onClick={() => onSelectStock?.(toSelectPayload(item))}
              >
                <td className="center"><span className="fbws-rank">{idx + 1}</span></td>
                <td className="center">
                  <span className={`fbws-score-chip ${gradeCls}`}>{item.totalScore}</span>
                </td>
                <td className="left">
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <strong style={{ color: "#0f172a" }}>{item.name}</strong>
                    <span className="fbws-code">{item.code}</span>
                    {item.topics?.[0] && <span className="fbws-tag">{item.topics[0]}</span>}
                    {!item.topics?.length && item.sectorHint && (
                      <span className="fbws-tag is-sector">{item.sectorHint}</span>
                    )}
                  </div>
                </td>
                <td className="center">
                  <span className={`fbws-pattern-badge ${patternCls}`}>{shortPatternLabel(item)}</span>
                </td>
                <td>{fmt(item.metrics?.circMvYi, 1, "亿")}</td>
                <td>{fmt(item.metrics?.turnoverPct, 2, "%")}</td>
                <td>{fmt(item.metrics?.volRatio5, 2, "x")}</td>
                <td>{fmt(item.metrics?.volStepRatio, 2, "x")}</td>
                <td>{fmt(item.metrics?.prevGainFromLow60, 1, "%")}</td>
                <td className="center">
                  <div className="fbws-mini-dims">
                    <span>{d.position?.score ?? 0}</span>
                    <span>{d.volume?.score ?? 0}</span>
                    <span>{d.pattern?.score ?? 0}</span>
                    <span>{d.quality?.score ?? 0}</span>
                    <span>{d.sector?.score ?? 0}</span>
                  </div>
                </td>
                <td
                  className="left"
                  onClick={(e) => {
                    if (typeof onOpenBullBear === "function") {
                      e.stopPropagation();
                      onOpenBullBear(item.code);
                    }
                  }}
                >
                  <div className="fbws-table-bb">
                    {topBull && (
                      <span className="fbws-bb-mini is-bull">多 {topBull.name} {topBull.score}</span>
                    )}
                    {topBear ? (
                      <span className="fbws-bb-mini is-bear">空 {topBear.name} {topBear.score}</span>
                    ) : (
                      <span className="fbws-bb-mini is-safe">无空头</span>
                    )}
                  </div>
                </td>
                <td className="left">
                  {item.penalties?.length ? (
                    <div className="fbws-penalties">
                      {item.penalties.map((p) => (
                        <span key={p.key} className="fbws-penalty">{p.label} {p.points}</span>
                      ))}
                    </div>
                  ) : (
                    <span style={{ color: "#94a3b8" }}>—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function FirstBoardWatchScore({
  date,
  keyword = "",
  selectedCode = "",
  onSelectStock,
  onOpenBullBear,
}) {
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterMode, setFilterMode] = useState("qualified");
  const [sortBy, setSortBy] = useState("score");
  const [layoutMode, setLayoutMode] = useState("cards");
  const [showRules, setShowRules] = useState(false);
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

  const sortItems = (list) => {
    const arr = [...list];
    if (sortBy === "pattern") return arr.sort((a, b) => (b.dimensions?.pattern?.score || 0) - (a.dimensions?.pattern?.score || 0) || b.totalScore - a.totalScore);
    if (sortBy === "volume") return arr.sort((a, b) => (b.dimensions?.volume?.score || 0) - (a.dimensions?.volume?.score || 0) || b.totalScore - a.totalScore);
    if (sortBy === "circMv") return arr.sort((a, b) => (a.metrics?.circMvYi ?? Infinity) - (b.metrics?.circMvYi ?? Infinity));
    if (sortBy === "turnover") return arr.sort((a, b) => (b.metrics?.turnoverPct ?? -1) - (a.metrics?.turnoverPct ?? -1));
    return arr.sort((a, b) => b.totalScore - a.totalScore || (b.dimensions?.pattern?.score || 0) - (a.dimensions?.pattern?.score || 0));
  };

  const { gradeA, gradeB, combinedQualified, below, filtered } = useMemo(() => {
    const rawA = (payload?.gradeA || []).filter(matchKw);
    const rawB = (payload?.gradeB || []).filter(matchKw);
    const rawBelow = (payload?.belowThreshold || []).filter(matchKw);
    const rawFiltered = (payload?.filteredOut || []).filter(matchKw);
    const matchFilter = (item) => {
      if (filterMode === "A") return item.grade === "A";
      if (filterMode === "B") return item.grade === "B";
      if (filterMode === "patternB") return item.patternType === "B";
      if (filterMode === "patternA") return item.patternType === "A";
      return true;
    };
    const nextA = filterMode === "B" ? [] : sortItems(rawA.filter(matchFilter));
    const nextB = filterMode === "A" ? [] : sortItems(rawB.filter(matchFilter));
    return {
      gradeA: nextA,
      gradeB: nextB,
      combinedQualified: sortItems([...nextA, ...nextB]),
      below: sortItems(rawBelow),
      filtered: rawFiltered,
    };
  }, [payload, kw, filterMode, sortBy]);

  if (loading) {
    return (
      <div className="fbws-empty">
        正在计算主板首板观察评分（聚合近 65 日日线、流通市值与并集板块多空）…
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

  const s = payload?.summary || {};

  return (
    <div className="fbws-root">
      <div className="fbws-toolbar">
        <div className="fbws-stats-strip">
          <div className="fbws-stat">
            <span className="fbws-stat-label">A级重点</span>
            <span className="fbws-stat-value is-a">{s.gradeACount ?? 0}</span>
          </div>
          <div className="fbws-stat">
            <span className="fbws-stat-label">B级备选</span>
            <span className="fbws-stat-value is-b">{s.gradeBCount ?? 0}</span>
          </div>
          <div className="fbws-stat">
            <span className="fbws-stat-label">主板首板</span>
            <span className="fbws-stat-value">{s.mainBoardFirstBoardCount ?? 0}</span>
          </div>
          <div className="fbws-stat">
            <span className="fbws-stat-label">未入选 / 过滤</span>
            <span className="fbws-stat-value is-muted">{s.belowThresholdCount ?? 0} / {s.filteredOutCount ?? 0}</span>
          </div>
        </div>

        <div className="fbws-controls">
          <div className="fbws-seg" role="tablist" aria-label="观察池筛选">
            {[
              { key: "qualified", label: "全部入选" },
              { key: "A", label: "仅A级" },
              { key: "B", label: "仅B级" },
              { key: "patternB", label: "形态B" },
              { key: "patternA", label: "形态A" },
            ].map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`fbws-seg-btn ${filterMode === opt.key ? "active" : ""}`}
                onClick={() => setFilterMode(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            className="fbws-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            aria-label="排序方式"
          >
            {Object.entries(SORT_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>

          <div className="fbws-seg" aria-label="视图切换">
            <button
              type="button"
              className={`fbws-seg-btn ${layoutMode === "cards" ? "active" : ""}`}
              onClick={() => setLayoutMode("cards")}
            >
              <LayoutGrid size={13} /> 卡片
            </button>
            <button
              type="button"
              className={`fbws-seg-btn ${layoutMode === "table" ? "active" : ""}`}
              onClick={() => setLayoutMode("table")}
            >
              <List size={13} /> 表格
            </button>
          </div>

          <button
            type="button"
            className={`fbws-rules-btn ${showRules ? "active" : ""}`}
            onClick={() => setShowRules((v) => !v)}
          >
            <Info size={13} /> 规则说明
          </button>
        </div>
      </div>

      {showRules && (
        <div className="fbws-rules-drawer">
          <span><b>版本：</b>观察评分 V{payload?.version}</span>
          <span><b>范围：</b>沪深主板 10cm 首板 · 流通市值 30~300 亿</span>
          <span><b>板块口径：</b>板块助攻（10分）与卡片最大多头/空头统一按「<b>全部产业二级板块 + 全部自定义题材并集去重</b>」计算</span>
          <span><b>权重：</b>低位安全 25 · 先期量能 25 · 形态匹配 25（形态B首板蓄势优先）· 首板质量 15 · 板块助攻 10</span>
          <span><b>分级：</b>A 级重点（≥80 分）· B 级备选（65~79 分）</span>
          <span><b>说明：</b>未启用高位加速股硬排除，暂未接入买入评分；点击任意多头/空头芯片可查看其 K 线，点击「完整多空」可切入板块多空标杆页。</span>
        </div>
      )}

      {layoutMode === "table" ? (
        combinedQualified.length === 0 ? (
          <div className="fbws-empty">当前筛选条件下暂无符合要求的观察标的。</div>
        ) : (
          <ScoreTable
            items={combinedQualified}
            selectedCode={selectedCode}
            onSelectStock={onSelectStock}
            onOpenBullBear={onOpenBullBear}
          />
        )
      ) : (
        <>
          {filterMode !== "B" && (
            <section className="fbws-section">
              <div className="fbws-section-head">
                <div className="fbws-section-title">
                  <span className="fbws-dot is-a" />
                  A 级重点观察
                  <span className="fbws-section-count">{gradeA.length} 只 · ≥80 分</span>
                </div>
              </div>
              {gradeA.length === 0 ? (
                <div className="fbws-empty">当前筛选条件下暂无 A 级重点观察标的。</div>
              ) : (
                <div className="fbws-grid">
                  {gradeA.map((item) => (
                    <ScoreCard
                      key={item.code}
                      item={item}
                      selectedCode={selectedCode}
                      onSelectStock={onSelectStock}
                      onOpenBullBear={onOpenBullBear}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {filterMode !== "A" && (
            <section className="fbws-section">
              <div className="fbws-section-head">
                <div className="fbws-section-title">
                  <span className="fbws-dot is-b" />
                  B 级备选观察
                  <span className="fbws-section-count">{gradeB.length} 只 · 65~79 分</span>
                </div>
              </div>
              {gradeB.length === 0 ? (
                <div className="fbws-empty">当前筛选条件下暂无 B 级备选观察标的。</div>
              ) : (
                <div className="fbws-grid">
                  {gradeB.map((item) => (
                    <ScoreCard
                      key={item.code}
                      item={item}
                      selectedCode={selectedCode}
                      onSelectStock={onSelectStock}
                      onOpenBullBear={onOpenBullBear}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      <div className="fbws-collapse">
        <button type="button" className="fbws-collapse-btn" onClick={() => setShowBelow((v) => !v)}>
          {showBelow ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          65 分以下主板首板（{below.length} 只）
        </button>
        {showBelow && (
          <div className="fbws-collapse-body">
            {below.length === 0 ? (
              <div style={{ color: "#64748b", fontSize: 12.5 }}>无</div>
            ) : layoutMode === "table" ? (
              <ScoreTable
                items={below}
                selectedCode={selectedCode}
                onSelectStock={onSelectStock}
                onOpenBullBear={onOpenBullBear}
              />
            ) : (
              <div className="fbws-grid">
                {below.map((item) => (
                  <ScoreCard
                    key={item.code}
                    item={item}
                    selectedCode={selectedCode}
                    onSelectStock={onSelectStock}
                    onOpenBullBear={onOpenBullBear}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="fbws-collapse">
        <button type="button" className="fbws-collapse-btn" onClick={() => setShowFiltered((v) => !v)}>
          {showFiltered ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <Filter size={13} />
          未通过硬性门槛（{filtered.length} 只）
        </button>
        {showFiltered && (
          <div className="fbws-collapse-body">
            {filtered.length === 0 ? (
              <div style={{ color: "#64748b", fontSize: 12.5 }}>无</div>
            ) : (
              <div className="fbws-filtered-list">
                {filtered.map((item) => (
                  <span key={item.code} className="fbws-filtered-chip">
                    <b style={{ color: "#0f172a" }}>{item.name}</b> ({item.code}) · {item.filterReason}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
