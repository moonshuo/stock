"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Info,
  LayoutGrid,
  LineChart,
  List,
  RefreshCw,
  Zap,
} from "lucide-react";
import "./firstBoardBuyScore.css";


const DIM_META = [
  { key: "bearRecovery", label: "空头弱转强", max: 30 },
  { key: "bullResonance", label: "多头高开", max: 25 },
  { key: "selfAuction", label: "自身竞价", max: 25 },
  { key: "watchBase", label: "观察底子", max: 20 },
];

function fmtPct(val, digits = 2) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "-";
  return `${num > 0 ? "+" : ""}${num.toFixed(digits)}%`;
}

function fmtRate(val) {
  const num = Number(val);
  return Number.isFinite(num) ? `${num.toFixed(1)}%` : "-";
}

function pnlClass(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num === 0) return "";
  return num > 0 ? "up" : "down";
}

function gradeClass(grade) {
  if (grade === "S") return "is-s";
  if (grade === "A") return "is-a";
  if (grade === "B") return "is-b";
  if (grade === "SKIP") return "is-skip";
  return "is-c";
}

function toSelectPayload(item) {
  return {
    code: item.code,
    name: item.name,
    price: item.openPrice,
    changePct: item.outcome?.tClosePct ?? item.openPct,
  };
}

function BuyCard({ item, selectedCode, onSelectStock, onOpenBullBear }) {
  const gCls = gradeClass(item.grade);
  const isSelected = selectedCode && selectedCode === item.code;
  const snap = item.sectorSnapshot || {};
  const outcome = item.outcome;

  return (
    <article className={`fbbs-card ${isSelected ? "is-selected" : ""}`}>
      <header className="fbbs-card-head">
        <div className="fbbs-card-left">
          <div className={`fbbs-score-pill ${gCls}`}>
            <span className="fbbs-score-num">{item.totalScore}</span>
            <span className="fbbs-score-grade">
              {item.grade === "SKIP" ? "未参与" : `${item.grade}级`}
            </span>
          </div>
          <div className="fbbs-identity">
            <div className="fbbs-title-row">
              <button
                type="button"
                className="fbbs-name-btn"
                onClick={() => onSelectStock?.(toSelectPayload(item))}
                title="点击查看历史日 K 线"
              >
                <span>{item.name}</span>
                <LineChart size={13} className="fbbs-kline-hint" />
              </button>
              <span className="fbbs-code">{item.code}</span>
              {item.openPct !== null && (
                <span className={`fbbs-open-chip ${pnlClass(item.openPct)}`}>
                  竞价 {fmtPct(item.openPct)}
                </span>
              )}
            </div>
            <div className="fbbs-sub-row">
              <span className="fbbs-tag">昨日观察 {item.watchScore}分</span>
              {item.topics?.slice(0, 2).map((t) => (
                <span key={t} className="fbbs-tag">{t}</span>
              ))}
              {!item.topics?.length && item.sectorHint && (
                <span className="fbbs-tag is-muted">{item.sectorHint}</span>
              )}
            </div>
          </div>
        </div>
        <span className={`fbbs-grade-badge ${gCls}`}>{item.gradeLabel}</span>
      </header>

      {/* 历史复盘验证条 */}
      {outcome && (
        <div className={`fbbs-outcome ${outcome.promotedTo2Board ? "is-win" : outcome.openToClosePct < 0 ? "is-loss" : ""}`}>
          <span className="fbbs-outcome-flag">
            {outcome.promotedTo2Board ? "✓ 晋级2连板" : `收盘 ${fmtPct(outcome.tClosePct)}`}
          </span>
          <span>
            开盘买→收盘：<b className={pnlClass(outcome.openToClosePct)}>{fmtPct(outcome.openToClosePct)}</b>
          </span>
          {outcome.hasT1 && (
            <>
              <span>
                次日开盘：<b className={pnlClass(outcome.nextOpenPnlPct)}>{fmtPct(outcome.nextOpenPnlPct)}</b>
              </span>
              <span>
                次日最高：<b className={pnlClass(outcome.nextHighPnlPct)}>{fmtPct(outcome.nextHighPnlPct)}</b>
              </span>
            </>
          )}
        </div>
      )}

      {/* 4 维进度条 */}
      <div className="fbbs-dims">
        {DIM_META.map((d) => {
          const obj = item.dimensions?.[d.key] || {};
          const val = Number(obj.score) || 0;
          const pct = Math.max(0, Math.min(100, (val / d.max) * 100));
          const warnNoBear = d.key === "bearRecovery" && obj.noBearConsistency;
          return (
            <div key={d.key} className="fbbs-dim" title={obj.detail || ""}>
              <div className="fbbs-dim-top">
                <span>{d.label}</span>
                <b className={warnNoBear ? "warn" : ""}>{val}/{d.max}</b>
              </div>
              <div className="fbbs-dim-track">
                <div
                  className={`fbbs-dim-fill ${warnNoBear ? "is-warn" : pct >= 75 ? "is-high" : pct >= 50 ? "is-mid" : "is-low"}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="fbbs-dim-note">{obj.detail}</span>
            </div>
          );
        })}
      </div>

      {/* 昨日并集前 30% 多空竞价对照 */}
      <div className="fbbs-peers">
        <div className="fbbs-peers-head">
          <span>
            {snap.focusMeta?.isNonMainline ? "非主线独立股（不进S/A）" : snap.focusMeta?.focused ? `${snap.focusMeta.mode === "burst" ? "早盘突发" : snap.focusMeta.mode === "mainline" ? "强主线" : "活跃支线"}「${snap.focusMeta.label}」` : "昨日并集前30%标杆"}（共 {snap.poolSize ?? 0} 股 · {snap.usingRelativeBears ? "相对空" : "空"} {snap.selectedBearCount ?? 0}/{snap.totalBearCount ?? 0} · 多 {snap.selectedBullCount ?? 0}/{snap.totalBullCount ?? 0}）
          </span>
          {typeof onOpenBullBear === "function" && (
            <button
              type="button"
              className="fbbs-link-btn"
              onClick={() => onOpenBullBear(item.code)}
            >
              看并集多空 <ArrowRight size={11} />
            </button>
          )}
        </div>
        <div className="fbbs-peers-row">
          <div className="fbbs-peer-col">
            <span className="fbbs-peer-label is-bear">{snap.usingRelativeBears ? "相对空头(后排锚)" : "空头弱转强锚"}</span>
            {snap.noBearConsistency ? (
              <span className="fbbs-consistency-warn">
                <AlertTriangle size={11} /> 昨日无空头 · 强一致易兑现（给 6/30）
              </span>
            ) : (
              <div className="fbbs-peer-chips">
                {snap.topBears?.map((b) => (
                  <button
                    key={b.code}
                    type="button"
                    className="fbbs-peer-chip is-bear"
                    onClick={() => onSelectStock?.({ code: b.code, name: b.name, changePct: b.closePct })}
                  >
                    <b>{b.name}</b>
                    <span className="fbbs-peer-meta">{b.yesterdayScore}</span>
                    <span className={pnlClass(b.openPct)}>
                      {b.openPct !== null ? fmtPct(b.openPct, 1) : "-"}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="fbbs-peer-col">
            <span className="fbbs-peer-label is-bull">多头高开锚</span>
            {snap.topBulls?.length ? (
              <div className="fbbs-peer-chips">
                {snap.topBulls.map((b) => (
                  <button
                    key={b.code}
                    type="button"
                    className="fbbs-peer-chip is-bull"
                    onClick={() => onSelectStock?.({ code: b.code, name: b.name, changePct: b.closePct })}
                  >
                    <b>{b.name}</b>
                    <span className="fbbs-peer-meta">{b.yesterdayScore}</span>
                    <span className={pnlClass(b.openPct)}>
                      {b.openPct !== null ? fmtPct(b.openPct, 1) : "-"}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <span className="fbbs-muted">昨日无显著多头</span>
            )}
          </div>
        </div>
      </div>

      {item.penalties?.length > 0 && (
        <div className="fbbs-penalties">
          {item.penalties.map((p) => (
            <span key={p.key} className={`fbbs-penalty ${p.points < 0 ? "is-neg" : "is-warn"}`}>
              <AlertTriangle size={11} />
              {p.label}{p.points < 0 ? ` ${p.points}` : ""}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

function BuyTable({ items, selectedCode, onSelectStock, showDate = false }) {
  return (
    <div className="fbbs-table-wrap">
      <table className="fbbs-table">
        <thead>
          <tr>
            {showDate && <th className="center">信号日</th>}
            <th className="center">总分</th>
            <th className="center">分级</th>
            <th className="left">股票</th>
            <th>竞价开盘</th>
            <th>观察分</th>
            <th>空头转强</th>
            <th>多头高开</th>
            <th>自身竞价</th>
            <th className="center">2连板</th>
            <th>当日盈亏</th>
            <th>次日开盘</th>
            <th>次日最高</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const gCls = gradeClass(item.grade);
            const o = item.outcome;
            const bearVal = item.dimensions?.bearRecovery?.score ?? item.bearScore ?? "-";
            const bullVal = item.dimensions?.bullResonance?.score ?? item.bullScore ?? "-";
            const selfVal = item.dimensions?.selfAuction?.score ?? item.selfScore ?? "-";
            const isSelected = selectedCode && selectedCode === item.code;
            return (
              <tr
                key={`${item.signalDate || ""}-${item.code}`}
                className={isSelected ? "is-selected" : ""}
                onClick={() => onSelectStock?.(toSelectPayload(item))}
              >
                {showDate && <td className="center fbbs-mono">{item.signalDate}</td>}
                <td className="center"><span className={`fbbs-score-chip ${gCls}`}>{item.totalScore}</span></td>
                <td className="center"><span className={`fbbs-grade-badge ${gCls}`}>{item.gradeLabel}</span></td>
                <td className="left">
                  <strong style={{ color: "#0f172a" }}>{item.name}</strong>{" "}
                  <span className="fbbs-code">{item.code}</span>
                </td>
                <td className={pnlClass(item.openPct)}>{fmtPct(item.openPct)}</td>
                <td>{item.watchScore}</td>
                <td>{bearVal}/30</td>
                <td>{bullVal}/25</td>
                <td>{selfVal}/25</td>
                <td className="center">
                  {o ? (o.promotedTo2Board ? <span className="up" style={{ fontWeight: 700 }}>✓ 是</span> : "否") : "-"}
                </td>
                <td className={pnlClass(o?.openToClosePct)}>{o ? fmtPct(o.openToClosePct) : "-"}</td>
                <td className={pnlClass(o?.nextOpenPnlPct)}>{o?.hasT1 ? fmtPct(o.nextOpenPnlPct) : "-"}</td>
                <td className={pnlClass(o?.nextHighPnlPct)}>{o?.hasT1 ? fmtPct(o.nextHighPnlPct) : "-"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BacktestBucketsTable({ buckets = [] }) {
  return (
    <div className="fbbs-table-wrap">
      <table className="fbbs-table">
        <thead>
          <tr>
            <th className="left">评分分档</th>
            <th>样本数</th>
            <th>晋级2板</th>
            <th>2板晋级率</th>
            <th>当日胜率</th>
            <th>开盘买→收盘</th>
            <th>次日开盘盈亏</th>
            <th>次日最高冲高</th>
            <th>次日收盘盈亏</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map((b) => (
            <tr key={b.key} className={b.key === "SA" ? "is-highlight" : b.key === "SKIP" ? "is-muted" : ""}>
              <td className="left"><strong>{b.label}</strong></td>
              <td>{b.outcomeCount}</td>
              <td>{b.promoteCount}</td>
              <td className={b.promoteRate >= 35 ? "up" : ""}><b>{fmtRate(b.promoteRate)}</b></td>
              <td>{fmtRate(b.dayWinRate)}</td>
              <td className={pnlClass(b.avgOpenToClosePct)}><b>{fmtPct(b.avgOpenToClosePct)}</b></td>
              <td className={pnlClass(b.avgNextOpenPnlPct)}>{b.t1SampleCount ? fmtPct(b.avgNextOpenPnlPct) : "-"}</td>
              <td className={pnlClass(b.avgNextHighPnlPct)}>{b.t1SampleCount ? fmtPct(b.avgNextHighPnlPct) : "-"}</td>
              <td className={pnlClass(b.avgNextClosePnlPct)}>{b.t1SampleCount ? fmtPct(b.avgNextClosePnlPct) : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function FirstBoardBuyScore({
  date = "",
  keyword = "",
  selectedCode = "",
  onSelectStock,
  onOpenBullBear,
  onTopicsUpdated,
}) {
  const [subMode, setSubMode] = useState("single"); // single | backtest
  const [forceLive, setForceLive] = useState(false);
  const [includeAll, setIncludeAll] = useState(false);
  const [filterMode, setFilterMode] = useState("all"); // all | SA | S
  const [layoutMode, setLayoutMode] = useState("cards");
  const [showRules, setShowRules] = useState(false);
  const [showLow, setShowLow] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);

  const [backtestDays, setBacktestDays] = useState(15);
  const [btMode, setBtMode] = useState("preset"); // preset | range
  const [btStartInput, setBtStartInput] = useState("");
  const [btEndInput, setBtEndInput] = useState("");
  const [btQuery, setBtQuery] = useState({ mode: "preset", days: 15, startDate: "", endDate: "" });
  const [btFilter, setBtFilter] = useState("SA"); // SA | ALL | S | SKIP

  const [payload, setPayload] = useState(null);
  const [btPayload, setBtPayload] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const notifiedAutoRef = useRef("");

  // 拉取单日评分
  useEffect(() => {
    if (subMode !== "single") return;
    let cancelled = false;
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    if (date && !forceLive) params.set("date", date);
    if (forceLive) params.set("mode", "live");
    if (includeAll) params.set("includeAll", "1");
    fetch(`/api/first-board/buy-score?${params.toString()}`, {
      cache: forceLive ? "no-store" : "no-cache",
    })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (cancelled) return;
        setPayload({ ...json, _requestedDate: date || "" });
        const auto = json?.aiAutoSummary;
        const count = (auto?.newlyClassifiedCount || 0) + (auto?.prunedCount || 0);
        const sig = `s:${json?.watchDate || ""}:${json?.signalDate || ""}:${count}`;
        if (count > 0 && notifiedAutoRef.current !== sig) {
          notifiedAutoRef.current = sig;
          onTopicsUpdated?.();
        }
      })
      .catch((err) => { if (!cancelled) setError(err.message || "买入评分加载失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [subMode, date, forceLive, includeAll, refreshTick]);

  // 拉取多日回测（支持预设天数与任意自定义起止日期区间）
  useEffect(() => {
    if (subMode !== "backtest") return;
    let cancelled = false;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ backtest: "1" });
    if (btQuery.mode === "range" && btQuery.startDate && btQuery.endDate) {
      params.set("startDate", btQuery.startDate);
      params.set("endDate", btQuery.endDate);
    } else {
      params.set("days", String(btQuery.days || backtestDays));
      if (date) params.set("endDate", date);
    }
    if (includeAll) params.set("includeAll", "1");
    fetch(`/api/first-board/buy-score?${params.toString()}`, { cache: "no-cache" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (cancelled) return;
        setBtPayload(json);
        if (!btStartInput && json?.startDate) setBtStartInput(json.startDate);
        if (!btEndInput && json?.endDate) setBtEndInput(json.endDate);
        const auto = json?.aiAutoSummary;
        const count = (auto?.newlyClassifiedCount || 0) + (auto?.prunedCount || 0);
        const sig = `bt:${json?.startDate || ""}:${json?.endDate || ""}:${count}`;
        if (count > 0 && notifiedAutoRef.current !== sig) {
          notifiedAutoRef.current = sig;
          onTopicsUpdated?.();
        }
      })
      .catch((err) => { if (!cancelled) setError(err.message || "历史回测加载失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [subMode, btQuery, date, includeAll]);

  const kw = keyword.trim().toLowerCase();
  const matchKw = (x) => {
    if (!kw) return true;
    return [x.code, x.name, x.sectorHint, ...(x.topics || [])].some((v) => String(v || "").toLowerCase().includes(kw));
  };

  const singleLists = useMemo(() => {
    const s = (payload?.gradeS || []).filter(matchKw);
    const a = (payload?.gradeA || []).filter(matchKw);
    const b = (payload?.gradeB || []).filter(matchKw);
    const c = (payload?.gradeC || []).filter(matchKw);
    const skip = (payload?.filteredHighOpen || []).filter(matchKw);
    let shown = [...s, ...a, ...b];
    if (filterMode === "SA") shown = [...s, ...a];
    else if (filterMode === "S") shown = s;
    return { s, a, b, c, skip, shown };
  }, [payload, kw, filterMode]);

  const btRecords = useMemo(() => {
    const raw = (btPayload?.records || []).filter(matchKw);
    if (btFilter === "S") return raw.filter((r) => r.eligible && r.grade === "S");
    if (btFilter === "SA") return raw.filter((r) => r.eligible && (r.grade === "S" || r.grade === "A"));
    if (btFilter === "SKIP") return raw.filter((r) => !r.eligible);
    return raw;
  }, [btPayload, kw, btFilter]);

  const saBucket = (payload?.buckets || []).find((b) => b.key === "SA");

  return (
    <div className="fbbs-root">
      {/* 顶部主切换栏 */}
      <div className="fbbs-toolbar">
        <div className="fbbs-toolbar-left">
          <div className="fbbs-seg">
            <button
              type="button"
              className={`fbbs-seg-btn ${subMode === "single" ? "active" : ""}`}
              onClick={() => setSubMode("single")}
            >
              <Zap size={13} /> 单日买入评分
            </button>
            <button
              type="button"
              className={`fbbs-seg-btn ${subMode === "backtest" ? "active" : ""}`}
              onClick={() => setSubMode("backtest")}
            >
              <BarChart3 size={13} /> 多日历史回测
            </button>
          </div>

          {subMode === "single" && (
            loading && payload?._requestedDate !== (date || "") ? (
              <span className="fbbs-date-pill">正在加载 <b>{date || "最新"}</b> ...</span>
            ) : payload ? (
              <span className="fbbs-date-pill">
                观察池 <b>{payload.watchDate}</b> → 竞价买入 <b>{payload.signalDate}</b>
                <span className={`fbbs-mode-dot ${payload.mode === "live" ? "is-live" : ""}`}>
                  {payload.snapshotSource === "scheduled_0930"
                    ? `09:30 自动快照${payload.capturedAt ? ` (${new Date(payload.capturedAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false })})` : ""}`
                    : payload.mode === "live"
                      ? "实时竞价"
                      : "历史复盘"}
                </span>
              </span>
            ) : null
          )}
          {subMode === "backtest" && btPayload && (
            <span className="fbbs-date-pill">
              回测区间 <b>{btPayload.startDate}</b> ~ <b>{btPayload.endDate}</b>（{btPayload.days} 个交易日）
            </span>
          )}
        </div>

        <div className="fbbs-controls">
          <label className="fbbs-check">
            <input
              type="checkbox"
              checked={includeAll}
              onChange={(e) => setIncludeAll(e.target.checked)}
            />
            包含全部主板首板
          </label>

          {subMode === "single" ? (
            <>
              <button
                type="button"
                className={`fbbs-action-btn ${forceLive ? "active" : ""}`}
                onClick={() => {
                  if (forceLive) setRefreshTick((v) => v + 1);
                  else setForceLive(true);
                }}
              >
                <RefreshCw size={12} /> {forceLive ? "刷新实时竞价" : "拉取实时竞价"}
              </button>
              {forceLive && (
                <button type="button" className="fbbs-action-btn" onClick={() => setForceLive(false)}>
                  回历史复盘
                </button>
              )}
              <div className="fbbs-seg">
                {[
                  { key: "all", label: "S+A+B" },
                  { key: "SA", label: "仅S+A" },
                  { key: "S", label: "仅S级" },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`fbbs-seg-btn ${filterMode === opt.key ? "active" : ""}`}
                    onClick={() => setFilterMode(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="fbbs-seg">
                <button
                  type="button"
                  className={`fbbs-seg-btn ${layoutMode === "cards" ? "active" : ""}`}
                  onClick={() => setLayoutMode("cards")}
                >
                  <LayoutGrid size={12} /> 卡片
                </button>
                <button
                  type="button"
                  className={`fbbs-seg-btn ${layoutMode === "table" ? "active" : ""}`}
                  onClick={() => setLayoutMode("table")}
                >
                  <List size={12} /> 表格
                </button>
              </div>
            </>
          ) : subMode === "backtest" ? (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <div className="fbbs-seg">
                {[15, 30, 60, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`fbbs-seg-btn ${btMode === "preset" && backtestDays === d ? "active" : ""}`}
                    onClick={() => {
                      setBtMode("preset");
                      setBacktestDays(d);
                      setBtQuery({ mode: "preset", days: d, startDate: "", endDate: "" });
                    }}
                  >
                    近{d}日
                  </button>
                ))}
              </div>
              <div className="fbbs-bt-range">
                <input
                  type="date"
                  value={btStartInput}
                  min={btPayload?.availableMinDate || undefined}
                  max={btEndInput || btPayload?.availableMaxDate || undefined}
                  onChange={(e) => setBtStartInput(e.target.value)}
                  className="fbbs-date-input"
                  aria-label="回测起始日期"
                />
                <span className="fbbs-muted">~</span>
                <input
                  type="date"
                  value={btEndInput}
                  min={btStartInput || btPayload?.availableMinDate || undefined}
                  max={btPayload?.availableMaxDate || undefined}
                  onChange={(e) => setBtEndInput(e.target.value)}
                  className="fbbs-date-input"
                  aria-label="回测截止日期"
                />
                <button
                  type="button"
                  className={`fbbs-action-btn ${btMode === "range" ? "active" : ""}`}
                  onClick={() => {
                    if (!btStartInput || !btEndInput) {
                      setError("请先选择回测起止日期");
                      return;
                    }
                    if (btStartInput > btEndInput) {
                      setError("回测起始日期不能晚于截止日期");
                      return;
                    }
                    setError("");
                    setBtMode("range");
                    setBtQuery({ mode: "range", days: 0, startDate: btStartInput, endDate: btEndInput });
                  }}
                >
                  开始回测
                </button>
              </div>
            </div>
          ) : null}

          <button
            type="button"
            className={`fbbs-action-btn ${showRules ? "active" : ""}`}
            onClick={() => setShowRules((v) => !v)}
          >
            <Info size={12} /> 规则说明
          </button>
        </div>
      </div>

      {showRules && (
        <div className="fbbs-rules-drawer">
          <span><b>候选来源：</b>昨日（T-1）一进二观察评分入选 A/B 级的主板首板（可勾选包含全部主板首板）。</span>
          <span><b>参与门槛：</b>只参与开盘竞价 <b>涨幅 ≤ 10% 且非一字涨停</b>；高开 &gt; 10% 或一字涨停归入「不参与对照」。</span>
          <span><b>主线引擎 v2.0（自上而下）：</b>T-1 全局 AI 归纳市场活跃主线（2~5 条，按日缓存）+ T 日 9:25 识别早盘突发主线（≥3 只 ≥+5% 先锋且 ≥1 只 ≥+7%）；未命中主线的首板标为「非主线独立股」严格封顶 B 级（不进 S/A）；无绝对空头时取最弱后排（至少 3 只 / 前 15%），分值封顶 <b>22/30</b>。</span>
          <span><b>权重分配：</b>空头弱转强 <b>30</b>（连续线性评分，无断崖归零；昨日无空头 = 强一致给 <b>6/30</b>）· 多头高开共振 <b>25</b>（连续线性：幅度15+红开率10）· 自身竞价 <b>25</b>（-3%~+10% 越低分越高，&lt;-3% 记 0 分）· 昨日观察底子 <b>20</b>。</span>
          <span><b>风控分级：</b>核心空头核按钮 -15 / 核心多头掉队 -12 / 自身低开&lt;-3% -15；S 级≥80 · A 级 68~79 · B 级 55~67 · C 级&lt;55。</span>
          <span><b>自动定时：</b>每个交易日早盘 <b>09:30</b> 自动锁定开盘竞价快照并计算买入评分。</span>
        </div>
      )}

      {(() => {
        const auto = subMode === "backtest" ? btPayload?.aiAutoSummary : payload?.aiAutoSummary;
        return (
          <>
            {auto?.quotaWarning && (
              <div
                role="alert"
                style={{
                  padding: "10px 14px",
                  borderRadius: 10,
                  background: auto.quotaWarning.level === "error" ? "#fef2f2" : "#fffbeb",
                  border: auto.quotaWarning.level === "error" ? "1px solid #fecaca" : "1px solid #fcd34d",
                  color: auto.quotaWarning.level === "error" ? "#b91c1c" : "#92400e",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                ⚠ {auto.quotaWarning.message}
              </div>
            )}
            {auto?.newlyClassifiedCount > 0 && (
              <div
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  background: "#eef2ff",
                  border: "1px solid #c7d2fe",
                  color: "#3730a3",
                  fontSize: 12.5,
                }}
              >
                已自动完成 AI 题材归类 <b>{auto.newlyClassifiedCount}</b> 只未归类首板
                {auto.syncedConceptCount > 0 ? `，同步 ${auto.syncedConceptCount} 个概念全量成分股` : ""}
                {auto.createdRoots?.length ? `（新建题材：${auto.createdRoots.join("、")}）` : ""}
                {auto.createdSubGroups?.length ? `（新建子分组：${auto.createdSubGroups.join("、")}）` : ""}
              </div>
            )}
          </>
        );
      })()}

      {!loading && subMode === "single" && !forceLive && date && payload?._requestedDate === date && payload?.signalDate && payload.signalDate !== date && (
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
          ⚠ {date} 为休市 / 非交易日，当前已自动展示最近交易日 <b>{payload.signalDate}</b> 的买入评分数据。
        </div>
      )}

      {error && <div role="alert" className="fbbs-error">{error}</div>}

      {loading ? (
        <div className="fbbs-empty">
          {subMode === "backtest"
            ? (btQuery.mode === "range"
              ? `正在运行 ${btQuery.startDate} ~ ${btQuery.endDate} 自定义区间历史回测（聚合全市场开盘竞价与并集多空）…`
              : `正在运行近 ${btQuery.days || backtestDays} 个交易日批量历史回测（聚合全市场开盘竞价与并集多空）…`)
            : "正在计算一进二竞价买入评分…"}
        </div>
      ) : subMode === "single" && payload ? (
        <>
          {Array.isArray(payload.activeThemes) && payload.activeThemes.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "9px 14px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0", marginBottom: 10, fontSize: 12.5 }}>
              <b style={{ color: "#0f172a" }}>今日市场活跃主线：</b>
              {payload.activeThemes.map((th) => {
                const isBurst = th.tier === "burst";
                const isMain = th.tier === "mainline";
                const bg = isBurst ? "#fff7ed" : isMain ? "#fef2f2" : "#eff6ff";
                const bd = isBurst ? "#fdba74" : isMain ? "#fecaca" : "#bfdbfe";
                const fg = isBurst ? "#c2410c" : isMain ? "#b91c1c" : "#1d4ed8";
                const tag = isBurst ? "早盘突发" : isMain ? "强主线" : "活跃支线";
                const countTxt = isBurst ? `${th.pioneerCount || 0}先锋` : `昨日${th.yesterdayCount || 0}/3日${th.triggeredCount || 0}`;
                return (
                  <span key={th.id} title={th.summary || ""} style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 9px", borderRadius: 999, background: bg, border: `1px solid ${bd}`, color: fg, fontWeight: 600 }}>
                    <span>{tag}</span>
                    <b style={{ color: "#0f172a" }}>{th.name}</b>
                    <span style={{ fontWeight: 400, opacity: 0.85 }}>{countTxt}</span>
                  </span>
                );
              })}
            </div>
          )}
          <div className="fbbs-stats-strip">
            <div className="fbbs-stat"><span>S级强共振</span><b className="is-s">{payload.summary?.gradeSCount ?? 0}</b></div>
            <div className="fbbs-stat"><span>A级可介入</span><b className="is-a">{payload.summary?.gradeACount ?? 0}</b></div>
            <div className="fbbs-stat"><span>B级观察</span><b className="is-b">{payload.summary?.gradeBCount ?? 0}</b></div>
            <div className="fbbs-stat"><span>高开&gt;10%/一字</span><b className="muted">{payload.summary?.skippedCount ?? 0}</b></div>
            {payload.mode === "historical" && saBucket && saBucket.outcomeCount > 0 && (
              <>
                <div className="fbbs-stat">
                  <span>S+A 二板晋级率</span>
                  <b className={saBucket.promoteRate >= 35 ? "up" : ""}>{fmtRate(saBucket.promoteRate)}</b>
                </div>
                <div className="fbbs-stat">
                  <span>S+A 开盘买均盈亏</span>
                  <b className={pnlClass(saBucket.avgOpenToClosePct)}>{fmtPct(saBucket.avgOpenToClosePct)}</b>
                </div>
              </>
            )}
          </div>

          {singleLists.shown.length === 0 ? (
            <div className="fbbs-empty">当前筛选条件下暂无达到 S/A/B 级的可参与标的（可展开下方低分回避或高开未参与对照）。</div>
          ) : layoutMode === "table" ? (
            <BuyTable items={singleLists.shown} selectedCode={selectedCode} onSelectStock={onSelectStock} />
          ) : (
            <div className="fbbs-grid">
              {singleLists.shown.map((item) => (
                <BuyCard
                  key={item.code}
                  item={item}
                  selectedCode={selectedCode}
                  onSelectStock={onSelectStock}
                  onOpenBullBear={onOpenBullBear}
                />
              ))}
            </div>
          )}

          <div className="fbbs-collapse">
            <button type="button" className="fbbs-collapse-btn" onClick={() => setShowLow((v) => !v)}>
              {showLow ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              C 级 / 风控回避（{singleLists.c.length} 只）
            </button>
            {showLow && (
              <div className="fbbs-collapse-body">
                {singleLists.c.length === 0 ? (
                  <div className="fbbs-muted">无</div>
                ) : layoutMode === "table" ? (
                  <BuyTable items={singleLists.c} selectedCode={selectedCode} onSelectStock={onSelectStock} />
                ) : (
                  <div className="fbbs-grid">
                    {singleLists.c.map((item) => (
                      <BuyCard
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

          <div className="fbbs-collapse">
            <button type="button" className="fbbs-collapse-btn" onClick={() => setShowSkipped((v) => !v)}>
              {showSkipped ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              竞价高开 &gt; 10% / 一字涨停（按规则不参与 · {singleLists.skip.length} 只）
            </button>
            {showSkipped && (
              <div className="fbbs-collapse-body">
                {singleLists.skip.length === 0 ? (
                  <div className="fbbs-muted">无</div>
                ) : layoutMode === "table" ? (
                  <BuyTable items={singleLists.skip} selectedCode={selectedCode} onSelectStock={onSelectStock} />
                ) : (
                  <div className="fbbs-grid">
                    {singleLists.skip.map((item) => (
                      <BuyCard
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
        </>
      ) : subMode === "backtest" && btPayload ? (
        <div className="fbbs-backtest">
          {btPayload.clamped && (
            <div style={{ padding: "8px 12px", borderRadius: 8, background: "#fffbeb", border: "1px solid #fcd34d", color: "#92400e", fontSize: 12 }}>
              所选区间超过单次上限，已自动截取该区间最近 <b>{btPayload.maxTradingDays || 120}</b> 个交易日（{btPayload.startDate} ~ {btPayload.endDate}）进行回测。
            </div>
          )}
          <BacktestBucketsTable buckets={btPayload.buckets || []} />

          <div className="fbbs-bt-bar">
            <strong style={{ fontSize: 13.5 }}>逐日信号明细（{btRecords.length} 条）</strong>
            <div className="fbbs-seg">
              {[
                { key: "SA", label: "S+A 买点" },
                { key: "S", label: "仅 S 级" },
                { key: "ALL", label: "全部信号" },
                { key: "SKIP", label: "高开>10%/一字对照" },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`fbbs-seg-btn ${btFilter === opt.key ? "active" : ""}`}
                  onClick={() => setBtFilter(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {btRecords.length === 0 ? (
            <div className="fbbs-empty">当前筛选条件下暂无回测信号记录。</div>
          ) : (
            <BuyTable items={btRecords} selectedCode={selectedCode} onSelectStock={onSelectStock} showDate />
          )}
        </div>
      ) : null}
    </div>
  );
}
