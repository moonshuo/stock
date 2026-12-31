"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Info,
  LineChart,
  Search,
  TrendingDown,
  TrendingUp,
  X,
  Layers,
  ShieldCheck,
} from "lucide-react";
import "./sectorBullBearPanel.css";

const BULL_DIMS = [
  { key: "strength", label: "涨幅强度", max: 35 },
  { key: "sealTime", label: "上板早晚", max: 25 },
  { key: "trend", label: "连板趋势", max: 25 },
  { key: "recognition", label: "领涨辨识", max: 15 },
];

const BEAR_DIMS = [
  { key: "prior", label: "前期高度", max: 35 },
  { key: "pattern", label: "当日杀伤", max: 40 },
  { key: "supply", label: "量能延续", max: 15 },
  { key: "capacity", label: "资金容量", max: 10 },
];

function fmtPct(val, digits = 2) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "-";
  return `${num > 0 ? "+" : ""}${num.toFixed(digits)}%`;
}

function fmtNum(val, digits = 2, suffix = "") {
  const num = Number(val);
  return Number.isFinite(num) ? `${num.toFixed(digits)}${suffix}` : "-";
}

function toSelectPayload(item) {
  return {
    code: item.code,
    name: item.name,
    price: item.metrics?.close,
    changePct: item.metrics?.pct,
    amountYi: item.metrics?.amountYi,
    limitType: item.metrics?.is20cm ? "20cm" : "10cm",
  };
}

function BullBearCard({ item, side, selectedCode, onSelectStock, onFocusUnion }) {
  const isBull = side === "bull";
  const isCore = item.totalScore >= 75;
  const dims = isBull ? BULL_DIMS : BEAR_DIMS;
  const m = item.metrics || {};
  const isSelected = selectedCode && selectedCode === item.code;

  return (
    <article className={`sbb-card ${isBull ? "is-bull" : "is-bear"} ${isSelected ? "is-selected" : ""}`}>
      <header className="sbb-card-head">
        <div className="sbb-card-left">
          <div className={`sbb-score-badge ${isBull ? "is-bull" : "is-bear"} ${isCore ? "is-core" : ""}`}>
            <span className="sbb-score-val">{item.totalScore}</span>
            <span className="sbb-score-tier">{item.tier}</span>
          </div>
          <div className="sbb-id-wrap">
            <div className="sbb-title-line">
              <button
                type="button"
                className="sbb-name-btn"
                onClick={() => onSelectStock?.(toSelectPayload(item))}
                title="点击查看历史日 K 线"
              >
                <span>{item.name}</span>
                <LineChart size={13} className="sbb-kline-ic" />
              </button>
              <span className="sbb-code">{item.code}</span>
              <span className={`sbb-pct ${m.pct >= 0 ? "up" : "down"}`}>{fmtPct(m.pct)}</span>
            </div>
            <div className="sbb-tags">
              {item.tags?.map((t) => (
                <span key={t} className={`sbb-tag ${isBull ? "is-bull" : "is-bear"}`}>{t}</span>
              ))}
              {item.matchedGroups?.slice(0, 2).map((g) => (
                <span key={g.key} className="sbb-tag is-group">
                  {g.type === "topic" ? "题材×1.0" : `主业×${Number(g.weight || 0.78).toFixed(2)}`} · {g.label}
                </span>
              ))}
            </div>
          </div>
        </div>
        {typeof onFocusUnion === "function" && (
          <button
            type="button"
            className="sbb-union-btn"
            onClick={() => onFocusUnion(item.code)}
            title="以该股为中心查看其全部产业+题材并集池"
          >
            查并集池
          </button>
        )}
      </header>

      <div className="sbb-metrics">
        {isBull ? (
          <>
            <div className="sbb-metric">
              <span>上板时间</span>
              <b>{m.isOneWordUp ? "一字" : m.sealTimeStr ? m.sealTimeStr.slice(0, 5) : "未封板"}</b>
            </div>
            <div className="sbb-metric">
              <span>连板高度</span>
              <b>{m.todayConsecutiveLimitUps > 0 ? `${m.todayConsecutiveLimitUps}板` : "-"}</b>
            </div>
            <div className="sbb-metric">
              <span>近3日涨幅</span>
              <b>{fmtPct(m.gain3, 1)}</b>
            </div>
            <div className="sbb-metric">
              <span>近5日涨幅</span>
              <b>{fmtPct(m.gain5, 1)}</b>
            </div>
            <div className="sbb-metric">
              <span>成交额</span>
              <b>{fmtNum(m.amountYi, 1, "亿")}</b>
            </div>
          </>
        ) : (
          <>
            <div className="sbb-metric">
              <span>日内回落</span>
              <b className="down">{fmtNum(m.drawdownFromHigh, 1, "%")}</b>
            </div>
            <div className="sbb-metric">
              <span>上影长度</span>
              <b>{fmtNum(m.upperShadowPct, 1, "%")}</b>
            </div>
            <div className="sbb-metric">
              <span>前期连板</span>
              <b>{m.prevConsecutiveLimitUps > 0 ? `${m.prevConsecutiveLimitUps}板` : "-"}</b>
            </div>
            <div className="sbb-metric">
              <span>近5日量比</span>
              <b>{fmtNum(m.volRatio5, 2, "x")}</b>
            </div>
            <div className="sbb-metric">
              <span>成交额</span>
              <b>{fmtNum(m.amountYi, 1, "亿")}</b>
            </div>
          </>
        )}
      </div>

      <div className="sbb-dims">
        {dims.map((d) => {
          const val = Number(item.dimensions?.[d.key]?.score) || 0;
          const width = Math.max(0, Math.min(100, (val / d.max) * 100));
          return (
            <div key={d.key} className="sbb-dim">
              <div className="sbb-dim-top">
                <span>{d.label}</span>
                <b>{val}/{d.max}</b>
              </div>
              <div className="sbb-dim-track">
                <div
                  className={`sbb-dim-fill ${isBull ? "is-bull" : "is-bear"}`}
                  style={{ width: `${width}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}

export default function SectorBullBearPanel({
  date = "",
  focusCode = "",
  onClearFocus,
  selectedCode = "",
  onSelectStock,
}) {
  const [overview, setOverview] = useState(null);
  const [detail, setDetail] = useState(null);
  const [activeGroupKey, setActiveGroupKey] = useState("");
  const [internalFocusCode, setInternalFocusCode] = useState("");
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState("");

  const [searchInput, setSearchInput] = useState("");
  const [showSuggest, setShowSuggest] = useState(false);
  const [groupFilter, setGroupFilter] = useState("all"); // all | topic | sector
  const [groupSort, setGroupSort] = useState("bear"); // bear | bull | activity
  const [groupKeyword, setGroupKeyword] = useState("");
  const [showRules, setShowRules] = useState(false);

  const effectiveFocusCode = focusCode || internalFocusCode;

  // 拉取全市场总览（同时提供秒搜联想词典）
  useEffect(() => {
    let cancelled = false;
    setLoadingOverview(true);
    setError("");
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    fetch(`/api/sector-bull-bear${qs}`, { cache: "no-cache" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (!cancelled) setOverview({ ...json, _requestedDate: date || "" });
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "加载板块多空总览失败");
      })
      .finally(() => {
        if (!cancelled) setLoadingOverview(false);
      });
    return () => { cancelled = true; };
  }, [date]);

  // 拉取个股并集池或单板块详情
  useEffect(() => {
    if (!effectiveFocusCode && !activeGroupKey) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    setError("");
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (effectiveFocusCode) params.set("code", effectiveFocusCode);
    else if (activeGroupKey) params.set("group", activeGroupKey);
    fetch(`/api/sector-bull-bear?${params.toString()}`, { cache: "no-cache" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (!cancelled) setDetail({ ...json, _requestedDate: date || "" });
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "加载并集池多空详情失败");
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => { cancelled = true; };
  }, [date, effectiveFocusCode, activeGroupKey]);

  const suggestions = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q || !overview?.stockSearchList) return [];
    return overview.stockSearchList
      .filter((s) => s.code.includes(q) || s.name.toLowerCase().includes(q))
      .slice(0, 10);
  }, [searchInput, overview]);

  const filteredGroups = useMemo(() => {
    const raw = overview?.activeGroups || [];
    const q = groupKeyword.trim().toLowerCase();
    const list = raw.filter((g) => {
      if (groupFilter !== "all" && g.type !== groupFilter) return false;
      if (!q) return true;
      return (
        g.label.toLowerCase().includes(q) ||
        g.topBulls?.some((b) => b.name.toLowerCase().includes(q) || b.code.includes(q)) ||
        g.topBears?.some((b) => b.name.toLowerCase().includes(q) || b.code.includes(q))
      );
    });
    return [...list].sort((a, b) => {
      if (groupSort === "bull") return b.topBullScore - a.topBullScore || b.limitUpCount - a.limitUpCount;
      if (groupSort === "activity") return b.limitUpCount + b.limitDownCount - (a.limitUpCount + a.limitDownCount);
      return b.topBearScore - a.topBearScore || b.limitDownCount - a.limitDownCount;
    });
  }, [overview, groupFilter, groupSort, groupKeyword]);

  function handleSelectFocusCode(code) {
    setActiveGroupKey("");
    setInternalFocusCode(code);
    setSearchInput("");
    setShowSuggest(false);
  }

  function handleBackToOverview() {
    setActiveGroupKey("");
    setInternalFocusCode("");
    setDetail(null);
    onClearFocus?.();
  }

  const isDetailMode = Boolean(effectiveFocusCode || activeGroupKey);

  return (
    <div className="sbb-root">
      {/* 顶部控制条 */}
      <div className="sbb-toolbar">
        <div className="sbb-search-wrap">
          <Search size={14} className="sbb-search-ic" />
          <input
            value={searchInput}
            onFocus={() => setShowSuggest(true)}
            onBlur={() => setTimeout(() => setShowSuggest(false), 160)}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setShowSuggest(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && suggestions[0]) {
                handleSelectFocusCode(suggestions[0].code);
              }
            }}
            placeholder="输入股票代码或名称（如 横店影视 / 天融信 / 锋龙股份）查并集板块多空…"
            className="sbb-search-input"
          />
          {showSuggest && suggestions.length > 0 && (
            <div className="sbb-suggest">
              {suggestions.map((s) => (
                <button
                  key={s.code}
                  type="button"
                  className="sbb-suggest-item"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectFocusCode(s.code);
                  }}
                >
                  <span>
                    <b>{s.name}</b> <span className="sbb-code">{s.code}</span>
                  </span>
                  <span className="sbb-suggest-right">
                    <span className={`sbb-pct ${s.pct >= 0 ? "up" : "down"}`}>{fmtPct(s.pct, 1)}</span>
                    <span className="sbb-suggest-meta">{s.groupCount}个归属</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="sbb-toolbar-actions">
          {(detail?.date || overview?.date) && (
            <span style={{ fontSize: 12, color: "#475569", fontWeight: 600, background: "#f1f5f9", padding: "4px 9px", borderRadius: 7 }}>
              交易日 {detail?.date || overview?.date}
            </span>
          )}
          {isDetailMode && (
            <button type="button" className="sbb-back-btn" onClick={handleBackToOverview}>
              <ArrowLeft size={13} /> 返回全市场活跃板块总览
            </button>
          )}
          <button
            type="button"
            className={`sbb-rules-btn ${showRules ? "active" : ""}`}
            onClick={() => setShowRules((v) => !v)}
          >
            <Info size={13} /> 多空规则说明
          </button>
        </div>
      </div>

      {!loadingOverview && !loadingDetail && date && (() => {
        const activeObj = (effectiveFocusCode || activeGroupKey) ? detail : overview;
        return activeObj?._requestedDate === date && activeObj?.date && activeObj.date !== date;
      })() && (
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
          ⚠ {date} 为休市 / 非交易日，当前已自动展示最近交易日 <b>{detail?.date || overview?.date}</b> 的板块多空数据。
        </div>
      )}

      {showRules && (
        <div className="sbb-rules-drawer">
          <div>
            <b>统一「板块池」口径：</b>按目标股所属的<strong>全部产业二级板块 + 全部自定义题材取并集去重</strong>（自动排除「总结位」「未分类题材库」「动态观察仓」并<strong>自动剔除 ST/*ST 股</strong>），允许同时选出多个多头与多个空头。
          </div>
          <div>
            <b>最大空头（满分 100）：</b>前期涨幅与高度 <b>35</b> · 当日负反馈杀伤 <b>40</b>（<strong>按回落幅度与跌幅连续线性打分，回落/跌幅越大分越高</strong>）· 放量出货与持续负反馈 <b>15</b>（放量连续线性 + 近3日余温）· 资金容量 <b>10</b>（对数平滑）。
          </div>
          <div>
            <b>最大多头（满分 100）：</b>当日涨幅与封板强度 <b>35</b>（归一化为主，20cm微加权，开板越少越强）· 最早上板时间 <b>25</b>（一字/秒板满分，复合同花顺涨停池与本地5分钟分时）· 近几日涨幅与连板高度 <b>25</b> · 资金容量与领涨地位 <b>15</b>。
          </div>
          <div>
            <b>分级阈值：</b>≥75 分 <b>核心多头 / 核心空头</b> · 60~74 分 <b>显著多头 / 显著空头</b> · 50~59 分 <b>偏强关注 / 轻度负反馈</b>。
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="sbb-error">
          {error}
        </div>
      )}

      {/* 模式 A：个股多归属并集池 / 单板块详情 */}
      {isDetailMode ? (
        loadingDetail ? (
          <div className="sbb-empty">正在计算合并板块池的最大多头与最大空头…</div>
        ) : detail ? (
          <div className="sbb-detail">
            <div className="sbb-detail-head">
              <div className="sbb-detail-title">
                {detail.mode === "stock-union" ? (
                  <>
                    <div className="sbb-focus-row">
                      <span className="sbb-mode-tag">并集板块池</span>
                      <button
                        type="button"
                        className="sbb-focus-name"
                        onClick={() => onSelectStock?.(toSelectPayload({
                          code: detail.focus.code,
                          name: detail.focus.name,
                          metrics: { close: detail.focus.close, pct: detail.focus.pct, is20cm: false },
                        }))}
                      >
                        {detail.focus.name}
                      </button>
                      <span className="sbb-code">{detail.focus.code}</span>
                      {Number.isFinite(detail.focus.pct) && (
                        <span className={`sbb-pct ${detail.focus.pct >= 0 ? "up" : "down"}`}>
                          {fmtPct(detail.focus.pct)}
                        </span>
                      )}
                    </div>
                    <div className="sbb-group-pills">
                      <Layers size={13} color="#64748b" />
                      {detail.groups?.length ? (
                        detail.groups.map((g) => (
                          <button
                            key={g.key}
                            type="button"
                            className={`sbb-group-pill ${g.type === "topic" ? "is-topic" : "is-sector"}`}
                            onClick={() => {
                              setInternalFocusCode("");
                              onClearFocus?.();
                              setActiveGroupKey(g.key);
                            }}
                            title="点击仅查看该单一分组的多空榜"
                          >
                            {g.type === "topic" ? "题材×1.0" : `主业×${Number(g.weight || 0.78).toFixed(2)}`} · {g.label}
                          </button>
                        ))
                      ) : (
                        <span className="sbb-muted">该股暂无已归类的产业或题材</span>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="sbb-focus-row">
                    <span className="sbb-mode-tag is-group">
                      {detail.group?.type === "topic" ? "自定义题材" : "产业分类"}
                    </span>
                    <strong style={{ fontSize: 18 }}>{detail.group?.label}</strong>
                  </div>
                )}
              </div>

              <div className="sbb-detail-stats">
                <div className="sbb-stat"><span>并集股数</span><b>{detail.poolSize}</b></div>
                <div className="sbb-stat"><span>涨停</span><b className="up">{detail.limitUpCount}</b></div>
                <div className="sbb-stat"><span>跌停/炸板</span><b className="down">{detail.limitDownCount} / {detail.brokenBoardCount}</b></div>
                <div className="sbb-stat"><span>多头标杆</span><b className="up">{detail.bullCount}</b></div>
                <div className="sbb-stat"><span>空头标杆</span><b className="down">{detail.bearCount}</b></div>
              </div>
            </div>

            <div className="sbb-dual-cols">
              <section className="sbb-col">
                <div className="sbb-col-head is-bull">
                  <TrendingUp size={15} />
                  <strong>板块最大多头榜</strong>
                  <span className="sbb-col-count">{detail.bulls?.length || 0} 只</span>
                </div>
                {detail.bulls?.length ? (
                  <div className="sbb-col-list">
                    {detail.bulls.map((item) => (
                      <BullBearCard
                        key={item.code}
                        item={item}
                        side="bull"
                        selectedCode={selectedCode}
                        onSelectStock={onSelectStock}
                        onFocusUnion={handleSelectFocusCode}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="sbb-empty">当前板块池暂无达到入选门槛的多头标杆。</div>
                )}
              </section>

              <section className="sbb-col">
                <div className="sbb-col-head is-bear">
                  <TrendingDown size={15} />
                  <strong>板块最大空头榜</strong>
                  <span className="sbb-col-count">{detail.bears?.length || 0} 只</span>
                </div>
                {detail.bears?.length ? (
                  <div className="sbb-col-list">
                    {detail.bears.map((item) => (
                      <BullBearCard
                        key={item.code}
                        item={item}
                        side="bear"
                        selectedCode={selectedCode}
                        onSelectStock={onSelectStock}
                        onFocusUnion={handleSelectFocusCode}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="sbb-empty is-safe">
                    <ShieldCheck size={16} /> 当前板块池无显著炸板/跌停等空头压制。
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : null
      ) : loadingOverview ? (
        <div className="sbb-empty">正在聚合全市场多空评分（近 22 日日线与涨停池首次封板时间）…</div>
      ) : overview ? (
        /* 模式 B：全市场活跃板块多空总览 */
        <div className="sbb-overview">
          <div className="sbb-top-summary">
            <div className="sbb-summary-card">
              <div className="sbb-summary-head is-bull">
                <TrendingUp size={14} /> 全市场核心多头 Top 6
                <span className="sbb-summary-sub">共 {overview.summary?.coreBullCount ?? 0} 只核心 · {overview.summary?.limitUpCount ?? 0} 涨停</span>
              </div>
              <div className="sbb-leader-chips">
                {(overview.topBulls || []).slice(0, 6).map((b) => (
                  <button
                    key={b.code}
                    type="button"
                    className="sbb-leader-chip is-bull"
                    onClick={() => handleSelectFocusCode(b.code)}
                    title="点击查看该股全部产业+题材并集池多空榜"
                  >
                    <span className="sbb-chip-score">{b.totalScore}</span>
                    <b>{b.name}</b>
                    <span className="sbb-chip-tag">
                      {b.metrics?.isOneWordUp ? "一字" : b.metrics?.sealTimeStr ? b.metrics.sealTimeStr.slice(0, 5) : fmtPct(b.metrics?.pct, 1)}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="sbb-summary-card">
              <div className="sbb-summary-head is-bear">
                <TrendingDown size={14} /> 全市场核心空头 Top 6
                <span className="sbb-summary-sub">共 {overview.summary?.coreBearCount ?? 0} 只核心 · {overview.summary?.limitDownCount ?? 0} 跌停 · {overview.summary?.brokenBoardCount ?? 0} 炸板</span>
              </div>
              <div className="sbb-leader-chips">
                {(overview.topBears || []).slice(0, 6).map((b) => (
                  <button
                    key={b.code}
                    type="button"
                    className="sbb-leader-chip is-bear"
                    onClick={() => handleSelectFocusCode(b.code)}
                    title="点击查看该股全部产业+题材并集池多空榜"
                  >
                    <span className="sbb-chip-score">{b.totalScore}</span>
                    <b>{b.name}</b>
                    <span className="sbb-chip-tag">{b.patternLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="sbb-filter-bar">
            <div className="sbb-seg">
              {[
                { key: "all", label: `全部活跃 (${overview.summary?.activeGroupCount ?? 0})` },
                { key: "topic", label: `自定义题材 (${overview.summary?.activeTopicCount ?? 0})` },
                { key: "sector", label: `产业分类 (${overview.summary?.activeSectorCount ?? 0})` },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`sbb-seg-btn ${groupFilter === opt.key ? "active" : ""}`}
                  onClick={() => setGroupFilter(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <select
                className="sbb-select"
                value={groupSort}
                onChange={(e) => setGroupSort(e.target.value)}
              >
                <option value="bear">空头最强优先</option>
                <option value="bull">多头最强优先</option>
                <option value="activity">涨跌停最活跃</option>
              </select>
              <div style={{ position: "relative" }}>
                <input
                  value={groupKeyword}
                  onChange={(e) => setGroupKeyword(e.target.value)}
                  placeholder="筛选板块或成分股…"
                  className="sbb-select"
                  style={{ width: 170, paddingRight: groupKeyword ? 24 : 10, cursor: "text" }}
                />
                {groupKeyword && (
                  <button
                    type="button"
                    onClick={() => setGroupKeyword("")}
                    style={{
                      position: "absolute",
                      right: 6,
                      top: 7,
                      border: "none",
                      background: "transparent",
                      color: "#94a3b8",
                      cursor: "pointer",
                      padding: 0,
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {filteredGroups.length === 0 ? (
            <div className="sbb-empty">当前筛选条件下暂无活跃板块/题材。</div>
          ) : (
            <div className="sbb-groups-grid">
              {filteredGroups.map((g) => (
                <article key={g.key} className="sbb-group-card">
                  <header className="sbb-group-card-head">
                    <button
                      type="button"
                      className="sbb-group-title-btn"
                      onClick={() => {
                        setInternalFocusCode("");
                        onClearFocus?.();
                        setActiveGroupKey(g.key);
                      }}
                    >
                      <span className={`sbb-type-dot ${g.type === "topic" ? "is-topic" : "is-sector"}`}>
                        {g.type === "topic" ? "题" : "产"}
                      </span>
                      <strong>{g.label}</strong>
                    </button>
                    <div className="sbb-group-meta">
                      <span>{g.poolSize}股</span>
                      {g.limitUpCount > 0 && <span className="up">{g.limitUpCount}涨停</span>}
                      {g.limitDownCount > 0 && <span className="down">{g.limitDownCount}跌停</span>}
                    </div>
                  </header>

                  <div className="sbb-group-lists">
                    <div className="sbb-mini-list">
                      <div className="sbb-mini-title is-bull">最大多头</div>
                      {g.topBulls?.length ? (
                        g.topBulls.map((b) => (
                          <button
                            key={b.code}
                            type="button"
                            className="sbb-mini-row"
                            onClick={() => onSelectStock?.(toSelectPayload(b))}
                          >
                            <span className="sbb-mini-name">
                              <span className="sbb-mini-score is-bull">{b.totalScore}</span>
                              {b.name}
                            </span>
                            <span className="sbb-mini-right up">
                              {b.metrics?.isOneWordUp
                                ? "一字"
                                : b.metrics?.sealTimeStr
                                  ? b.metrics.sealTimeStr.slice(0, 5)
                                  : fmtPct(b.metrics?.pct, 1)}
                            </span>
                          </button>
                        ))
                      ) : (
                        <div className="sbb-mini-empty">—</div>
                      )}
                    </div>

                    <div className="sbb-mini-list">
                      <div className="sbb-mini-title is-bear">最大空头</div>
                      {g.topBears?.length ? (
                        g.topBears.map((b) => (
                          <button
                            key={b.code}
                            type="button"
                            className="sbb-mini-row"
                            onClick={() => onSelectStock?.(toSelectPayload(b))}
                          >
                            <span className="sbb-mini-name">
                              <span className="sbb-mini-score is-bear">{b.totalScore}</span>
                              {b.name}
                            </span>
                            <span className="sbb-mini-right down">{b.patternLabel}</span>
                          </button>
                        ))
                      ) : (
                        <div className="sbb-mini-empty is-safe">无压制</div>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
