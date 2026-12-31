"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Edit3,
  FolderInput,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
  CheckCircle2,
} from "lucide-react";
import { StockDays } from "./TopicQuotes";

function fmtPct(v) {
  if (!Number.isFinite(Number(v))) return "-";
  const n = Number(v);
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtNum(v, digits = 2) {
  return Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : "-";
}

function pctColor(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "#475569";
  return n > 0 ? "#dc2626" : "#15803d";
}

const LEVEL_META = {
  red: {
    badgeBg: "#fef2f2",
    badgeFg: "#b91c1c",
    badgeBorder: "#ef4444",
    cardBorder: "#f87171",
    headerBg: "#fef2f2",
    dot: "🔴",
    tagBg: "#fee2e2",
    tagFg: "#991b1b",
  },
  orange: {
    badgeBg: "#fffbeb",
    badgeFg: "#b45309",
    badgeBorder: "#f59e0b",
    cardBorder: "#fcd34d",
    headerBg: "#fffbeb",
    dot: "🟠",
    tagBg: "#fef3c7",
    tagFg: "#92400e",
  },
  green: {
    badgeBg: "#f0fdf4",
    badgeFg: "#15803d",
    badgeBorder: "#22c55e",
    cardBorder: "#bbf7d0",
    headerBg: "#f0fdf4",
    dot: "🟢",
    tagBg: "#dcfce7",
    tagFg: "#166534",
  },
};

export default function ExitMonitorPanel({ stocks = [], onExit }) {
  const [date, setDate] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [autoRefresh, setAutoRefresh] = useState(false);
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const prevAlertStateRef = useRef(new Map());

  const [selectedStock, setSelectedStock] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [editingCode, setEditingCode] = useState("");
  const [formCode, setFormCode] = useState("");
  const [formName, setFormName] = useState("");
  const [formMode, setFormMode] = useState("relay");
  const [formCost, setFormCost] = useState("");
  const [formStopLoss, setFormStopLoss] = useState("5");
  const [formNote, setFormNote] = useState("");
  const [formQuery, setFormQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const stockIndex = useMemo(() => {
    return (stocks || [])
      .map((s) => ({
        code: String(s?.code || "").replace(/\D/g, "").padStart(6, "0").slice(-6),
        name: String(s?.name || "").trim(),
      }))
      .filter((s) => /^\d{6}$/.test(s.code));
  }, [stocks]);

  const suggestions = useMemo(() => {
    const q = formQuery.trim().toLowerCase();
    if (!q || editingCode) return [];
    const exact = [];
    const partial = [];
    for (const s of stockIndex) {
      if (s.code === q || s.name.toLowerCase() === q) exact.push(s);
      else if (partial.length < 8 && (s.code.includes(q) || s.name.toLowerCase().includes(q))) partial.push(s);
    }
    return [...exact, ...partial].slice(0, 8);
  }, [formQuery, stockIndex, editingCode]);

  async function loadMonitor(targetDate = "", isManual = false) {
    if (isManual) setRefreshing(true);
    else if (!data) setLoading(true);
    setError("");
    try {
      const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : "";
      const res = await fetch(`/api/exit-monitor${qs}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setData(json);

      // 桌面通知：对新进入 🔴 立即清仓 或 🟠 首次衰竭（先走一部分）各弹一次
      const nextStates = new Map();
      if (notifyEnabled && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        for (const item of json.items || []) {
          const exCnt = Number(item.metrics?.exhaustionCount) || 0;
          const stateKey = `${item.level}:${exCnt}`;
          nextStates.set(item.code, stateKey);
          const prevKey = prevAlertStateRef.current.get(item.code) || "";
          const [prevLevel, prevExStr] = prevKey.split(":");
          const prevEx = Number(prevExStr) || 0;
          if (item.level === "red" && prevLevel !== "red") {
            const firstReason = item.reasons?.[0]?.text || "触发清仓信号";
            new Notification(`🔴 立即清仓：${item.name} (${item.code})`, {
              body: firstReason,
            });
          } else if (item.level === "orange" && exCnt === 1 && prevEx < 1) {
            const firstReason = item.reasons?.[0]?.text || "首次上攻衰竭，建议先走一部分";
            new Notification(`🟠 首次衰竭·先走一部分：${item.name} (${item.code})`, {
              body: firstReason,
            });
          }
        }
      } else {
        for (const item of json.items || []) {
          nextStates.set(item.code, `${item.level}:${Number(item.metrics?.exhaustionCount) || 0}`);
        }
      }
      prevAlertStateRef.current = nextStates;
    } catch (err) {
      setError(err.message || "加载清仓提醒失败");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    loadMonitor("");
  }, []);

  useEffect(() => {
    if (!autoRefresh || date) return undefined;
    const timer = setInterval(() => {
      loadMonitor("", true);
    }, 30_000);
    return () => clearInterval(timer);
  }, [autoRefresh, date, notifyEnabled]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        if (showModal) setShowModal(false);
        else if (selectedStock) setSelectedStock(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showModal, selectedStock]);

  function openAddModal() {
    setEditingCode("");
    setFormCode("");
    setFormName("");
    setFormQuery("");
    setFormMode("relay");
    setFormCost("");
    setFormStopLoss("5");
    setFormNote("");
    setShowModal(true);
  }

  function openEditModal(item) {
    setEditingCode(item.code);
    setFormCode(item.code);
    setFormName(item.name);
    setFormQuery(`${item.name} ${item.code}`);
    setFormMode(item.mode || "relay");
    setFormCost(item.metrics?.costPrice != null ? String(item.metrics.costPrice) : "");
    setFormStopLoss(item.metrics?.stopLossPct != null ? String(Math.abs(item.metrics.stopLossPct)) : "5");
    setFormNote(item.note || "");
    setShowModal(true);
  }

  async function handleSaveHolding() {
    const code = formCode.replace(/\D/g, "").slice(0, 6);
    if (!/^\d{6}$/.test(code)) {
      setError("请选择或输入有效的 6 位股票代码");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/exit-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: editingCode ? "update" : "add",
          date,
          code,
          name: formName || code,
          mode: formMode,
          costPrice: formCost === "" ? null : Number(formCost),
          stopLossPct: formStopLoss === "" ? -5 : -Math.abs(Number(formStopLoss)),
          note: formNote,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      if (json.data) setData(json.data);
      setShowModal(false);
      setNotice(`已${editingCode ? "更新" : "添加"}持仓：${formName || code} (${code})`);
    } catch (err) {
      setError(err.message || "保存持仓失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveHolding(item) {
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/exit-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", code: item.code, date }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      if (json.data) setData(json.data);
      setNotice(`已将 ${item.name}(${item.code}) 标记清仓并移出监控列表`);
    } catch (err) {
      setError(err.message || "移除失败");
    }
  }

  async function handleImportObservation() {
    setError("");
    setNotice("");
    setRefreshing(true);
    try {
      const res = await fetch("/api/exit-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import_observation", date }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      if (json.data) setData(json.data);
      setNotice(
        json.addedCount > 0
          ? `已从「观察仓」${json.snapshotDate} 导入 ${json.addedCount} 只买入股`
          : json.snapshotDate
            ? `「观察仓」${json.snapshotDate} 中的买入股均已在监控列表中（共 ${json.foundCodes?.length || 0} 只）`
            : "「观察仓」中暂未找到买入股快照",
      );
    } catch (err) {
      setError(err.message || "导入失败");
    } finally {
      setRefreshing(false);
    }
  }

  async function toggleDesktopNotify() {
    if (notifyEnabled) {
      setNotifyEnabled(false);
      return;
    }
    if (typeof window === "undefined" || !("Notification" in window)) {
      setError("当前浏览器不支持桌面通知");
      return;
    }
    const perm = Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
    if (perm === "granted") {
      setNotifyEnabled(true);
      setNotice("已开启桌面提醒：有持仓新触发「立即清仓」时将自动弹窗提示");
    } else {
      setError("桌面通知权限未授权，请在浏览器地址栏设置中允许");
    }
  }

  const summary = data?.summary || { total: 0, redCount: 0, orangeCount: 0, greenCount: 0 };
  const items = data?.items || [];

  return (
    <main style={{ minHeight: "100vh", background: "#f3f6fa", padding: "16px 20px 48px", boxSizing: "border-box" }}>
      <div style={{ maxWidth: 1320, margin: "0 auto", display: "grid", gap: 14 }}>
        {/* Header */}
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
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              {onExit && (
                <button
                  type="button"
                  onClick={onExit}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "6px 10px",
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                    background: "#f8fafc",
                    color: "#334155",
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  <ArrowLeft size={14} /> 返回
                </button>
              )}
              <div>
                <h1 style={{ margin: 0, fontSize: 19, color: "#0f172a", display: "flex", alignItems: "center", gap: 8 }}>
                  <ShieldAlert size={20} color="#dc2626" />
                  持仓清仓提醒 v2.0 · 盘中精细量价纪律
                </h1>
                <p style={{ margin: "4px 0 0", fontSize: 13, color: "#475569" }}>
                  竞价不及预期直接清仓 · 盘中首次上攻衰竭先走一部分 · 二次衰竭全清 · 尾盘未封板全清 · 结合纯题材多空锚与实时分时均线
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                onClick={openAddModal}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "none",
                  background: "#0f172a",
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <Plus size={14} /> 添加持仓
              </button>
              <button
                type="button"
                onClick={handleImportObservation}
                disabled={refreshing}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "1px solid #2563eb",
                  background: "#eff6ff",
                  color: "#1d4ed8",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <FolderInput size={14} /> 从观察仓导入买入股
              </button>
              <button
                type="button"
                onClick={() => loadMonitor(date, true)}
                disabled={loading || refreshing}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "1px solid #cbd5e1",
                  background: "#fff",
                  color: "#334155",
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                <RefreshCw size={14} /> {refreshing ? "刷新中…" : "刷新行情"}
              </button>
            </div>
          </div>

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
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center", color: "#334155" }}>
              <span style={{ padding: "2px 9px", borderRadius: 999, background: data?.isLive ? "#dcfce7" : "#f1f5f9", color: data?.isLive ? "#166534" : "#475569", fontWeight: 600, fontSize: 12 }}>
                {data?.isLive ? "实时" : "复盘"} · {data?.session?.label || "加载中"}
              </span>
              <span>日期 <b>{data?.date || "-"}</b>（对比前日 {data?.prevDate || "-"}）</span>
              <span>持仓 <b>{summary.total}</b></span>
              <span style={{ color: "#b91c1c" }}>🔴 立即清仓 <b>{summary.redCount}</b></span>
              <span style={{ color: "#b45309" }}>🟠 逢高减仓 <b>{summary.orangeCount}</b></span>
              <span style={{ color: "#15803d" }}>🟢 持股格局 <b>{summary.greenCount}</b></span>
            </div>

            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {(data?.availableDates || []).length > 0 && (
                <select
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    loadMonitor(e.target.value, true);
                  }}
                  style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12.5 }}
                >
                  <option value="">最新实时 / 最近交易日</option>
                  {data.availableDates.slice(0, 30).map((d) => (
                    <option key={d} value={d}>
                      复盘 {d}
                    </option>
                  ))}
                </select>
              )}
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, color: "#475569", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  disabled={Boolean(date)}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                每 30 秒自动刷新
              </label>
              <button
                type="button"
                onClick={toggleDesktopNotify}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "4px 9px",
                  borderRadius: 6,
                  border: notifyEnabled ? "1px solid #dc2626" : "1px solid #cbd5e1",
                  background: notifyEnabled ? "#fef2f2" : "#fff",
                  color: notifyEnabled ? "#b91c1c" : "#475569",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                {notifyEnabled ? <Bell size={13} /> : <BellOff size={13} />}
                {notifyEnabled ? "桌面提醒已开" : "开启桌面提醒"}
              </button>
            </div>
          </div>
        </header>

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

        {loading ? (
          <div style={{ padding: 48, textAlign: "center", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8", color: "#64748b" }}>
            正在评估持仓股清仓风险…
          </div>
        ) : items.length === 0 ? (
          <div style={{ padding: 48, textAlign: "center", background: "#fff", borderRadius: 12, border: "1px solid #d8e0e8", display: "grid", gap: 14, justifyItems: "center" }}>
            <div style={{ fontSize: 15, color: "#334155", fontWeight: 600 }}>暂未添加监控中的持仓股票</div>
            <div style={{ fontSize: 13, color: "#64748b" }}>
              你可以一键从「观察仓」最新交易日导入「买入股」，或点击上方「添加持仓」手动录入代码与成本价。
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={handleImportObservation}
                style={{ padding: "8px 16px", borderRadius: 8, border: "1px solid #2563eb", background: "#eff6ff", color: "#1d4ed8", fontWeight: 600, cursor: "pointer" }}
              >
                从观察仓导入买入股
              </button>
              <button
                type="button"
                onClick={openAddModal}
                style={{ padding: "8px 16px", borderRadius: 8, border: "none", background: "#0f172a", color: "#fff", fontWeight: 600, cursor: "pointer" }}
              >
                手动添加持仓
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(420px, 1fr))", gap: 14 }}>
            {items.map((item) => {
              const st = LEVEL_META[item.level] || LEVEL_META.green;
              const m = item.metrics || {};
              const snap = item.sectorSnapshot || {};
              return (
                <article
                  key={item.code}
                  style={{
                    background: "#fff",
                    border: `1.5px solid ${st.cardBorder}`,
                    borderRadius: 12,
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {/* Card Top */}
                  <div
                    style={{
                      padding: "11px 14px",
                      background: st.headerBg,
                      borderBottom: `1px solid ${st.cardBorder}`,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => setSelectedStock({ code: item.code, name: item.name, price: m.price })}
                        style={{ background: "none", border: "none", padding: 0, fontSize: 17, fontWeight: 700, color: "#0f172a", cursor: "pointer", textDecoration: "underline", textDecorationColor: "#cbd5e1", textUnderlineOffset: 3 }}
                      >
                        {item.name}
                      </button>
                      <span style={{ fontFamily: "monospace", fontSize: 12.5, color: "#475569", background: "rgba(255,255,255,0.7)", padding: "1px 6px", borderRadius: 4 }}>
                        {item.code}
                      </span>
                      <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "#fff", border: "1px solid #cbd5e1", color: "#334155" }}>
                        {item.mode === "trend" ? "趋势波段" : "短线接力"}
                      </span>
                    </div>
                    <span
                      style={{
                        padding: "3px 10px",
                        borderRadius: 999,
                        background: "#fff",
                        border: `1.5px solid ${st.badgeBorder}`,
                        color: st.badgeFg,
                        fontSize: 12.5,
                        fontWeight: 700,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {st.dot} {item.actionLabel}
                    </span>
                  </div>

                  {/* Metrics Grid */}
                  <div style={{ padding: "12px 14px", display: "grid", gap: 10 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, fontSize: 12.5 }}>
                      <div>
                        <div style={{ color: "#64748b", fontSize: 11 }}>现价 / 涨跌</div>
                        <div style={{ fontWeight: 700, color: pctColor(m.pct) }}>
                          {fmtNum(m.price)} <span style={{ fontSize: 11.5 }}>{fmtPct(m.pct)}</span>
                        </div>
                      </div>
                      <div>
                        <div style={{ color: "#64748b", fontSize: 11 }}>开盘 / 高点回落</div>
                        <div style={{ fontWeight: 600 }}>
                          <span style={{ color: pctColor(m.openPct) }}>{fmtPct(m.openPct)}</span>
                          <span style={{ color: "#64748b", fontSize: 11 }}> / -{fmtNum(m.pullbackFromHighPct)}%</span>
                        </div>
                      </div>
                      <div>
                        <div style={{ color: "#64748b", fontSize: 11 }}>持仓盈亏 / 止损</div>
                        <div style={{ fontWeight: 700, color: m.pnlPct != null ? pctColor(m.pnlPct) : "#94a3b8" }}>
                          {m.pnlPct != null ? fmtPct(m.pnlPct) : "未填成本"}
                          <span style={{ color: "#94a3b8", fontSize: 10.5, fontWeight: 400 }}> ({m.stopLossPct}%)</span>
                        </div>
                      </div>
                      <div>
                        <div style={{ color: "#64748b", fontSize: 11 }}>MA5 / MA10</div>
                        <div style={{ fontWeight: 600, color: "#334155" }}>
                          {fmtNum(m.ma5)} / {fmtNum(m.ma10)}
                        </div>
                      </div>
                    </div>

                    {/* Intraday VWAP / Amt / Exhaustion Bar */}
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        alignItems: "center",
                        padding: "6px 9px",
                        borderRadius: 7,
                        background: "#f8fafc",
                        border: "1px solid #e2e8f0",
                        fontSize: 11.5,
                      }}
                    >
                      <span style={{ color: "#475569" }}>
                        分时均线 <b>{m.vwap != null ? fmtNum(m.vwap, 3) : "-"}</b>
                      </span>
                      {m.vwap != null && (
                        <span
                          style={{
                            padding: "1px 6px",
                            borderRadius: 4,
                            fontWeight: 600,
                            background: m.belowVwap ? "#dcfce7" : "#fee2e2",
                            color: m.belowVwap ? "#166534" : "#b91c1c",
                          }}
                        >
                          {m.belowVwap ? "均线下" : "均线上"}
                        </span>
                      )}
                      {m.amtRatioPrevDay != null && (
                        <span style={{ padding: "1px 6px", borderRadius: 4, background: "#fff", border: "1px solid #cbd5e1", color: "#334155" }}>
                          占昨额 <b>{fmtNum(m.amtRatioPrevDay, 1)}%</b>
                        </span>
                      )}
                      {(() => {
                        const exCnt = Number(m.exhaustionCount) || 0;
                        const evs = Array.isArray(m.exhaustionEvents) ? m.exhaustionEvents : [];
                        const lastEv = evs.length ? evs[evs.length - 1] : null;
                        if (exCnt >= 2) {
                          return (
                            <span style={{ padding: "1px 6px", borderRadius: 4, background: "#fee2e2", color: "#b91c1c", fontWeight: 600 }}>
                              上攻衰竭 {exCnt} 次{lastEv ? ` (${lastEv.time} 清仓)` : " (清仓)"}
                            </span>
                          );
                        }
                        if (exCnt === 1) {
                          return (
                            <span style={{ padding: "1px 6px", borderRadius: 4, background: "#fef3c7", color: "#92400e", fontWeight: 600 }}>
                              上攻衰竭 1 次{lastEv ? ` (${lastEv.time} ${fmtPct(lastEv.pct)})` : ""}
                            </span>
                          );
                        }
                        return (
                          <span style={{ padding: "1px 6px", borderRadius: 4, background: "#f1f5f9", color: "#64748b" }}>
                            上攻衰竭 0 次
                          </span>
                        );
                      })()}
                    </div>

                    {/* Reasons */}
                    <div style={{ display: "grid", gap: 5 }}>
                      {(item.reasons || []).map((r, idx) => {
                        const rm = LEVEL_META[r.level] || LEVEL_META.green;
                        return (
                          <div key={idx} style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 12.5, lineHeight: 1.45, color: "#1e293b" }}>
                            <span style={{ flexShrink: 0, padding: "1px 6px", borderRadius: 4, background: rm.tagBg, color: rm.tagFg, fontSize: 11, fontWeight: 600 }}>
                              {r.tag}
                            </span>
                            <span>{r.text}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Pure Topic Peers */}
                    <div style={{ padding: "8px 10px", borderRadius: 8, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 12, display: "grid", gap: 5 }}>
                      <div style={{ color: "#475569", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
                        <span>
                          关联池：{(snap.groups || []).map((g) => g.label).join("、") || "独立股"}（{snap.poolSize || 0} 股）
                        </span>
                        {Number(m.unsealedStreak) > 0 && <span style={{ color: "#b91c1c", fontWeight: 600 }}>已开板 {m.unsealedStreak} 分钟</span>}
                      </div>
                      {((snap.topBulls || []).length > 0 || (snap.topBears || []).length > 0) && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {(snap.topBulls || []).slice(0, 3).map((p) => (
                            <span key={`bull-${p.code}`} style={{ padding: "1px 6px", borderRadius: 4, background: "#fff", border: "1px solid #fecaca", fontSize: 11.5 }}>
                              多 {p.name} <b style={{ color: pctColor(p.pct) }}>{fmtPct(p.pct)}</b>
                            </span>
                          ))}
                          {(snap.topBears || []).slice(0, 3).map((p) => (
                            <span key={`bear-${p.code}`} style={{ padding: "1px 6px", borderRadius: 4, background: "#fff", border: "1px solid #bbf7d0", fontSize: 11.5 }}>
                              空 {p.name} <b style={{ color: pctColor(p.pct) }}>{fmtPct(p.pct)}</b>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Suggestion + Actions */}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, paddingTop: 4, borderTop: "1px solid #f1f5f9", fontSize: 12 }}>
                      <span style={{ color: "#475569" }}>{item.suggestion}</span>
                      <div style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          style={{ display: "inline-flex", alignItems: "center", gap: 3, padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#334155", fontSize: 12, cursor: "pointer" }}
                        >
                          <Edit3 size={12} /> 编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveHolding(item)}
                          style={{ display: "inline-flex", alignItems: "center", gap: 3, padding: "4px 8px", borderRadius: 6, border: "1px solid #fecaca", background: "#fef2f2", color: "#b91c1c", fontSize: 12, cursor: "pointer" }}
                        >
                          <Trash2 size={12} /> 已清仓移除
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Modal */}
      {showModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setShowModal(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1200,
            background: "rgba(15, 23, 42, 0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div style={{ width: "100%", maxWidth: 460, background: "#fff", borderRadius: 14, border: "1px solid #cbd5e1", boxShadow: "0 20px 50px rgba(15,23,42,0.25)", overflow: "hidden" }}>
            <div style={{ padding: "14px 18px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 16, color: "#0f172a" }}>{editingCode ? `编辑持仓：${formName} (${formCode})` : "添加持仓监控"}</strong>
              <button type="button" onClick={() => setShowModal(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "#475569" }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: "16px 18px", display: "grid", gap: 12, fontSize: 13 }}>
              {!editingCode && (
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontWeight: 600 }}>搜索股票代码或名称</label>
                  <input
                    autoFocus
                    value={formQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormQuery(val);
                      if (/^\d{6}$/.test(val.trim())) {
                        setFormCode(val.trim());
                        const hit = stockIndex.find((s) => s.code === val.trim());
                        if (hit) setFormName(hit.name);
                      }
                    }}
                    placeholder="例如：002735 或 王子新材"
                    style={{ padding: "7px 10px", borderRadius: 7, border: "1px solid #cbd5e1" }}
                  />
                  {suggestions.length > 0 && (
                    <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden" }}>
                      {suggestions.map((s) => (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => {
                            setFormCode(s.code);
                            setFormName(s.name);
                            setFormQuery(`${s.name} ${s.code}`);
                          }}
                          style={{ width: "100%", textAlign: "left", padding: "6px 10px", border: "none", borderBottom: "1px solid #f1f5f9", background: formCode === s.code ? "#eff6ff" : "#fff", cursor: "pointer", fontSize: 12.5 }}
                        >
                          <b>{s.name}</b> <span style={{ fontFamily: "monospace", color: "#64748b" }}>{s.code}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {formCode && (
                    <div style={{ fontSize: 12, color: "#15803d" }}>
                      已选择：<b>{formName || formCode}</b> ({formCode})
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: "grid", gap: 6 }}>
                <label style={{ fontWeight: 600 }}>持股模式</label>
                <div style={{ display: "flex", gap: 8 }}>
                  {[
                    { key: "relay", label: "短线接力（次日弱转强/尾盘未晋级）" },
                    { key: "trend", label: "趋势波段（5/10日线破位）" },
                  ].map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setFormMode(opt.key)}
                      style={{
                        flex: 1,
                        padding: "7px 8px",
                        borderRadius: 7,
                        border: formMode === opt.key ? "1.5px solid #2563eb" : "1px solid #cbd5e1",
                        background: formMode === opt.key ? "#eff6ff" : "#fff",
                        color: formMode === opt.key ? "#1d4ed8" : "#475569",
                        fontSize: 12,
                        fontWeight: formMode === opt.key ? 600 : 400,
                        cursor: "pointer",
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <label style={{ display: "grid", gap: 5 }}>
                  <span style={{ fontWeight: 600 }}>买入成本价（选填）</span>
                  <input
                    type="number"
                    step="0.01"
                    value={formCost}
                    onChange={(e) => setFormCost(e.target.value)}
                    placeholder="如 15.20"
                    style={{ padding: "7px 10px", borderRadius: 7, border: "1px solid #cbd5e1" }}
                  />
                </label>
                <label style={{ display: "grid", gap: 5 }}>
                  <span style={{ fontWeight: 600 }}>硬止损幅度（%）</span>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    max="20"
                    value={formStopLoss}
                    onChange={(e) => setFormStopLoss(e.target.value)}
                    style={{ padding: "7px 10px", borderRadius: 7, border: "1px solid #cbd5e1" }}
                  />
                </label>
              </div>

              <label style={{ display: "grid", gap: 5 }}>
                <span style={{ fontWeight: 600 }}>备注（选填）</span>
                <input
                  value={formNote}
                  onChange={(e) => setFormNote(e.target.value)}
                  placeholder="例如：首板回封买入、防炸板"
                  style={{ padding: "7px 10px", borderRadius: 7, border: "1px solid #cbd5e1" }}
                />
              </label>
            </div>
            <div style={{ padding: "12px 18px", background: "#f8fafc", borderTop: "1px solid #e2e8f0", display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setShowModal(false)} style={{ padding: "7px 14px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}>
                取消
              </button>
              <button
                type="button"
                disabled={saving || !formCode}
                onClick={handleSaveHolding}
                style={{ padding: "7px 16px", borderRadius: 8, border: "none", background: saving || !formCode ? "#94a3b8" : "#0f172a", color: "#fff", fontWeight: 600, cursor: "pointer" }}
              >
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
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
              <StockDays code={selectedStock.code} day={data?.date || ""} quote={selectedStock} />
            </div>
          </aside>
        </>
      )}
    </main>
  );
}
