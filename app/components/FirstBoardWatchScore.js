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
  TrendingUp,
  TrendingDown,
  Layers,
  X,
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

function fmtPct(val, digits = 2) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "-";
  return `${num > 0 ? "+" : ""}${num.toFixed(digits)}%`;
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
    changePct: peer.metrics?.pct ?? peer.pct,
    price: peer.metrics?.close,
    limitType: peer.metrics?.is20cm ? "20cm" : "10cm",
  };
}

function unionScopeText(pool) {
  if (!pool?.groups?.length) return "暂无板块/题材归属";
  const labels = pool.groups.map((g) => g.label);
  const shown = labels.slice(0, 2).join(" + ");
  const more = labels.length > 2 ? ` 等${labels.length}类` : "";
  return `${shown}${more} · 并集 ${pool.poolSize ?? 0} 股 · ${pool.limitUpCount ?? 0}涨停`;
}

function UnionBullBearModal({ target, date, onClose, onSelectStock, onOpenBullBear }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!target?.code) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ code: target.code });
    if (date) params.set("date", date);
    fetch(`/api/sector-bull-bear?${params.toString()}`, { cache: "no-cache" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => { if (!cancelled) setDetail(json); })
      .catch((err) => { if (!cancelled) setError(err.message || "加载并集板块多空失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [target?.code, date]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (!target) return null;

  const groups = detail?.groups || target.sectorPool?.groups || [];
  const bulls = detail?.bulls || [];
  const bears = detail?.bears || [];

  return (
    <>
      <div className="fbws-modal-backdrop" onClick={onClose} />
      <div className="fbws-modal" role="dialog" aria-modal="true" aria-label={`${target.name} 并集板块多空标杆`}>
        <header className="fbws-modal-head">
          <div className="fbws-modal-title-wrap">
            <div className="fbws-modal-title-row">
              <span className="fbws-modal-badge">并集板块多空</span>
              <strong>{target.name}</strong>
              <span className="fbws-code">{target.code}</span>
              <span className="fbws-modal-date">{detail?.date || date || ""}</span>
            </div>
            <div className="fbws-modal-groups">
              <Layers size={12} color="#64748b" />
              {groups.length ? groups.map((g) => (
                <span key={g.key} className={`fbws-modal-gpill ${g.type === "topic" ? "is-topic" : ""}`}>
                  {g.type === "topic" ? "题材" : "主业"} · {g.label} {g.type === "topic" ? "×1.0" : `×${Number(g.weight || 0.78).toFixed(2)}`}
                </span>
              )) : <span className="fbws-muted">暂无板块/题材归属</span>}
            </div>
          </div>

          <div className="fbws-modal-actions">
            {typeof onOpenBullBear === "function" && (
              <button
                type="button"
                className="fbws-modal-open-btn"
                onClick={() => {
                  onClose?.();
                  onOpenBullBear(target.code);
                }}
              >
                全屏多空页打开 <ArrowRight size={12} />
              </button>
            )}
            <button type="button" className="fbws-modal-close" onClick={onClose} aria-label="关闭弹窗">
              <X size={16} />
            </button>
          </div>
        </header>

        {detail && (
          <div className="fbws-modal-stats">
            <span>并集池 <b>{detail.poolSize}</b> 股</span>
            <span>涨停 <b className="fbws-up">{detail.limitUpCount}</b></span>
            <span>跌停/炸板 <b className="fbws-down">{detail.limitDownCount} / {detail.brokenBoardCount}</b></span>
            <span>多头标杆 <b className="fbws-up">{detail.bullCount}</b> 只</span>
            <span>空头标杆 <b className="fbws-down">{detail.bearCount}</b> 只</span>
            <span className="fbws-modal-tip">点击任意股票可直接在右侧展开日 K 线</span>
          </div>
        )}

        <div className="fbws-modal-body">
          {loading ? (
            <div className="fbws-empty">正在加载 {target.name} 所属并集板块的最大多头与最大空头…</div>
          ) : error ? (
            <div role="alert" style={{ padding: 14, borderRadius: 10, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 13 }}>
              {error}
            </div>
          ) : (
            <div className="fbws-modal-cols">
              <section className="fbws-modal-col">
                <div className="fbws-modal-col-head is-bull">
                  <TrendingUp size={14} />
                  <strong>板块最大多头榜</strong>
                  <span>{bulls.length} 只</span>
                </div>
                {bulls.length === 0 ? (
                  <div className="fbws-modal-empty">当前并集池暂无达到入选门槛的多头标杆。</div>
                ) : (
                  <div className="fbws-modal-list">
                    {bulls.map((b) => (
                      <div key={b.code} className="fbws-modal-item is-bull">
                        <div className={`fbws-modal-score is-bull ${b.totalScore >= 75 ? "is-core" : ""}`}>
                          <b>{b.totalScore}</b>
                          <span>{b.tier}</span>
                        </div>
                        <div className="fbws-modal-item-main">
                          <div className="fbws-modal-item-top">
                            <button
                              type="button"
                              className="fbws-modal-name"
                              onClick={() => onSelectStock?.(toPeerSelectPayload(b))}
                            >
                              {b.name}
                              <LineChart size={12} />
                            </button>
                            <span className="fbws-code">{b.code}</span>
                            <span className={`fbws-modal-pct ${(b.metrics?.pct ?? 0) >= 0 ? "fbws-up" : "fbws-down"}`}>
                              {fmtPct(b.metrics?.pct)}
                            </span>
                            <span className="fbws-modal-kv">
                              {b.metrics?.isOneWordUp ? "一字板" : b.metrics?.sealTimeStr ? `${b.metrics.sealTimeStr.slice(0, 5)}上板` : "未封板"}
                            </span>
                            {b.metrics?.todayConsecutiveLimitUps > 1 && (
                              <span className="fbws-modal-kv is-bull">{b.metrics.todayConsecutiveLimitUps}连板</span>
                            )}
                            <span className="fbws-modal-kv">额 {fmt(b.metrics?.amountYi, 1, "亿")}</span>
                          </div>
                          <div className="fbws-modal-item-tags">
                            {b.tags?.map((t) => (
                              <span key={t} className="fbws-mtag is-bull">{t}</span>
                            ))}
                            {b.matchedGroups?.slice(0, 2).map((g) => (
                              <span key={g.key} className="fbws-mtag">
                                {g.type === "topic" ? "题材×1.0" : `主业×${Number(g.weight || 0.78).toFixed(2)}`}·{g.label}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="fbws-modal-col">
                <div className="fbws-modal-col-head is-bear">
                  <TrendingDown size={14} />
                  <strong>板块最大空头榜</strong>
                  <span>{bears.length} 只</span>
                </div>
                {bears.length === 0 ? (
                  <div className="fbws-modal-empty is-safe">
                    <ShieldCheck size={14} /> 无显著空头压制（注意：昨日若为强一致无空头，次日易遭兑现）
                  </div>
                ) : (
                  <div className="fbws-modal-list">
                    {bears.map((b) => (
                      <div key={b.code} className="fbws-modal-item is-bear">
                        <div className={`fbws-modal-score is-bear ${b.totalScore >= 75 ? "is-core" : ""}`}>
                          <b>{b.totalScore}</b>
                          <span>{b.tier}</span>
                        </div>
                        <div className="fbws-modal-item-main">
                          <div className="fbws-modal-item-top">
                            <button
                              type="button"
                              className="fbws-modal-name"
                              onClick={() => onSelectStock?.(toPeerSelectPayload(b))}
                            >
                              {b.name}
                              <LineChart size={12} />
                            </button>
                            <span className="fbws-code">{b.code}</span>
                            <span className={`fbws-modal-pct ${(b.metrics?.pct ?? 0) >= 0 ? "fbws-up" : "fbws-down"}`}>
                              {fmtPct(b.metrics?.pct)}
                            </span>
                            <span className="fbws-modal-kv is-bear">回落 {fmt(b.metrics?.drawdownFromHigh, 1, "%")}</span>
                            {b.metrics?.prevConsecutiveLimitUps > 1 && (
                              <span className="fbws-modal-kv">前{b.metrics.prevConsecutiveLimitUps}板</span>
                            )}
                            {Number.isFinite(b.metrics?.volRatio5) && (
                              <span className="fbws-modal-kv">量比 {fmt(b.metrics.volRatio5, 2, "x")}</span>
                            )}
                          </div>
                          <div className="fbws-modal-item-tags">
                            {b.tags?.map((t) => (
                              <span key={t} className="fbws-mtag is-bear">{t}</span>
                            ))}
                            {b.matchedGroups?.slice(0, 2).map((g) => (
                              <span key={g.key} className="fbws-mtag">
                                {g.type === "topic" ? "题材×1.0" : `主业×${Number(g.weight || 0.78).toFixed(2)}`}·{g.label}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ScoreCard({ item, selectedCode, onSelectStock, onOpenModal }) {
  const isA = item.grade === "A";
  const isB = item.grade === "B";
  const gradeCls = isA ? "is-a" : isB ? "is-b" : "is-c";
  const patternCls = item.patternType === "B" ? "is-b" : item.patternType === "A" ? "is-a" : "";
  const isSelected = selectedCode && selectedCode === item.code;
  const sectorLabel = item.dimensions?.sector?.label;
  const pool = item.sectorPool || null;
  const topBulls = (pool?.topBulls || []).slice(0, 2);
  const topBears = (pool?.topBears || []).slice(0, 2);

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
            <button
              type="button"
              className="fbws-pool-link"
              onClick={() => onOpenModal?.(item)}
            >
              多空弹窗 <ArrowRight size={11} />
            </button>
          </div>
          <div className="fbws-pool-chips">
            {topBulls.length ? topBulls.map((b, idx) => (
              <button
                key={`bull-${b.code}`}
                type="button"
                className="fbws-bb-chip is-bull"
                onClick={() => onSelectStock?.(toPeerSelectPayload(b))}
                title={`点击查看 ${b.name} 日 K 线`}
              >
                <span className="fbws-bb-role">多</span>
                <b>{b.name}</b>
                <span className="fbws-bb-score">{b.score}分</span>
                {b.sealTime ? (
                  <span className="fbws-bb-meta">{b.sealTime.slice(0, 5)}</span>
                ) : Number.isFinite(b.pct) ? (
                  <span className="fbws-bb-meta">+{b.pct.toFixed(1)}%</span>
                ) : null}
                {idx === topBulls.length - 1 && pool.bullCount > topBulls.length && (
                  <span className="fbws-bb-more">+{pool.bullCount - topBulls.length}</span>
                )}
              </button>
            )) : (
              <span className="fbws-bb-empty">无显著多头</span>
            )}

            {topBears.length ? topBears.map((b, idx) => (
              <button
                key={`bear-${b.code}`}
                type="button"
                className="fbws-bb-chip is-bear"
                onClick={() => onSelectStock?.(toPeerSelectPayload(b))}
                title={`点击查看 ${b.name} 日 K 线`}
              >
                <span className="fbws-bb-role">空</span>
                <b>{b.name}</b>
                <span className="fbws-bb-score">{b.score}分</span>
                {b.tags?.[0] && <span className="fbws-bb-meta">{b.tags[0]}</span>}
                {idx === topBears.length - 1 && pool.bearCount > topBears.length && (
                  <span className="fbws-bb-more">+{pool.bearCount - topBears.length}</span>
                )}
              </button>
            )) : (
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

function ScoreTable({ items, selectedCode, onSelectStock, onOpenModal }) {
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
            <th className="left">并集多空（点击弹窗）</th>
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
                  className="left fbws-table-bb-cell"
                  title="点击弹出该股完整并集板块最大多头与最大空头榜单"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenModal?.(item);
                  }}
                >
                  <div className="fbws-table-bb">
                    {topBull ? (
                      <span className="fbws-bb-mini is-bull">
                        多 {topBull.name} {topBull.score}
                        {pool.bullCount > 1 ? ` +${pool.bullCount - 1}` : ""}
                      </span>
                    ) : (
                      <span className="fbws-bb-mini is-empty">无多头</span>
                    )}
                    {topBear ? (
                      <span className="fbws-bb-mini is-bear">
                        空 {topBear.name} {topBear.score}
                        {pool.bearCount > 1 ? ` +${pool.bearCount - 1}` : ""}
                      </span>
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
  const [modalTarget, setModalTarget] = useState(null);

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
        if (!cancelled) setPayload({ ...json, _requestedDate: date || "" });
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
  const effectiveDate = payload?.date || date || "";

  return (
    <div className="fbws-root">
      <div className="fbws-toolbar">
        <div className="fbws-stats-strip">
          {payload?.date && (
            <div className="fbws-stat">
              <span className="fbws-stat-label">交易日</span>
              <span className="fbws-stat-value" style={{ fontSize: 13 }}>{payload.date}</span>
            </div>
          )}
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

      {!loading && date && payload?._requestedDate === date && payload?.date && payload.date !== date && (
        <div
          role="status"
          style={{
            padding: "8px 12px",
            borderRadius: 9,
            background: "#fffbeb",
            border: "1px solid #fcd34d",
            color: "#92400e",
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          ⚠ {date} 为休市 / 非交易日，当前已自动展示最近交易日 <b>{payload.date}</b> 的观察评分数据。
        </div>
      )}

      {showRules && (
        <div className="fbws-rules-drawer">
          <span><b>版本：</b>观察评分 V{payload?.version}</span>
          <span><b>范围：</b>沪深主板 10cm 首板 · 流通市值 25~300 亿</span>
          <span><b>板块口径：</b>板块助攻（10分）与最大多头/空头弹窗统一按「<b>全部产业二级板块 + 全部自定义题材并集去重</b>」计算</span>
          <span><b>权重：</b>低位安全 25 · 先期量能 25 · 形态匹配 25（形态B首板蓄势优先）· 首板质量 15 · 板块助攻 10</span>
          <span><b>分级：</b>A 级重点（≥80 分）· B 级备选（65~79 分）</span>
          <span><b>操作：</b>点击卡片「多空弹窗」或表格「并集多空」列即可原地弹出完整多头/空头榜，弹窗内点股名可直接在右侧看日 K 线。</span>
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
            onOpenModal={setModalTarget}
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
                      onOpenModal={setModalTarget}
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
                      onOpenModal={setModalTarget}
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
                onOpenModal={setModalTarget}
              />
            ) : (
              <div className="fbws-grid">
                {below.map((item) => (
                  <ScoreCard
                    key={item.code}
                    item={item}
                    selectedCode={selectedCode}
                    onSelectStock={onSelectStock}
                    onOpenModal={setModalTarget}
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

      {modalTarget && (
        <UnionBullBearModal
          target={modalTarget}
          date={effectiveDate}
          onClose={() => setModalTarget(null)}
          onSelectStock={onSelectStock}
          onOpenBullBear={onOpenBullBear}
        />
      )}
    </div>
  );
}
