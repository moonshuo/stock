"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Flame, RefreshCw, Search, FolderPlus, Layers, ChevronDown, ChevronRight, X, CheckCircle2, Inbox, Tag, Plus, Sparkles, AlertTriangle } from "lucide-react";
import { StockDays } from "./TopicQuotes";
import FirstBoardWatchScore from "./FirstBoardWatchScore";
import FirstBoardBuyScore from "./FirstBoardBuyScore";
import SectorBullBearPanel from "./SectorBullBearPanel";

const NEW_TOPIC_VALUE = "__NEW_TOPIC__";
const TOPIC_DOT_COLORS = ["#3656c6", "#0f9d76", "#d97706", "#7c3aed", "#e11d48", "#0284c7", "#16a34a", "#ea580c"];

function findScrollParent(el) {
  let node = el?.parentElement || null;
  while (node && node !== document.body && node !== document.documentElement) {
    const oy = window.getComputedStyle(node).overflowY;
    if ((oy === "auto" || oy === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function topicDotColor(title) {
  const s = String(title || "");
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return TOPIC_DOT_COLORS[hash % TOPIC_DOT_COLORS.length];
}

function fmtNum(val, digits = 2) {
  return Number.isFinite(Number(val)) ? Number(val).toFixed(digits) : "-";
}

function renderReasonTags(reasonText) {
  const parts = String(reasonText || "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) {
    return <span style={{ color: "#94a3b8", fontSize: 12 }}>—</span>;
  }
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
      {parts.map((part, idx) => (
        <span
          key={`${part}-${idx}`}
          style={{
            display: "inline-flex",
            alignItems: "center",
            padding: "1px 6px",
            borderRadius: 5,
            background: "#eff6ff",
            border: "1px solid #bfdbfe",
            color: "#1e40af",
            fontSize: 11.5,
            fontWeight: 500,
            lineHeight: 1.45,
          }}
        >
          {part}
        </span>
      ))}
    </div>
  );
}

function boardBadgeStyle(limitType) {
  if (limitType === "20cm") return { bg: "#fef3c7", fg: "#92400e", border: "#f59e0b" };
  if (limitType === "30cm") return { bg: "#fae8ff", fg: "#86198f", border: "#d946ef" };
  return { bg: "#fee2e2", fg: "#991b1b", border: "#f87171" };
}

export default function FirstBoardPanel({ stocks = [], onExit }) {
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
  const [hoveredCode, setHoveredCode] = useState("");
  const [activeTopicId, setActiveTopicId] = useState("");
  const [bullBearFocusCode, setBullBearFocusCode] = useState("");
  const [aiClassifying, setAiClassifying] = useState(false);
  const [aiStatus, setAiStatus] = useState(null);
  const [classifyVersion, setClassifyVersion] = useState(0);
  const [customTopicsTree, setCustomTopicsTree] = useState([]);
  const [pitTopicsState, setPitTopicsState] = useState({ loading: false, code: "", asOfDate: "", topics: null, autoFilled: false });
  const [intradayToasts, setIntradayToasts] = useState([]);
  const [sidebarTopicQuery, setSidebarTopicQuery] = useState("");
  const unclassifiedCardRef = useRef(null);

  // 弹窗归类状态
  const [classifyTarget, setClassifyTarget] = useState(null);
  const [modalTopicId, setModalTopicId] = useState("");
  const [modalSubNodeId, setModalSubNodeId] = useState("");
  const [modalNewTitle, setModalNewTitle] = useState("");
  const [modalError, setModalError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [parking, setParking] = useState(false);

  const loadCustomTopicsTree = () => {
    fetch("/api/custom-topics", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (Array.isArray(j?.topics)) setCustomTopicsTree(j.topics); })
      .catch(() => {});
  };

  useEffect(() => {
    loadCustomTopicsTree();
  }, [classifyVersion]);

  const stockTopicsMap = useMemo(() => {
    const EXCLUDED = new Set(["总结位", "未分类题材库", "观察仓", "动态观察仓"]);
    const map = new Map();
    for (const root of customTopicsTree || []) {
      if (!root || root.dynamic) continue;
      const topicTitle = String(root.title || "").trim();
      if (!topicTitle || EXCLUDED.has(topicTitle)) continue;
      const walk = (node, pathArr) => {
        if (!node) return;
        if (node.node_type === "stock" && node.stock_code) {
          const code = String(node.stock_code).replace(/\D/g, "").padStart(6, "0").slice(-6);
          if (code && code !== "000000") {
            const subPath = pathArr.slice(1).join(" / ");
            const list = map.get(code) || [];
            if (!list.some((x) => x.topicTitle === topicTitle && x.subPath === subPath)) {
              list.push({ topicTitle, subPath });
              map.set(code, list);
            }
          }
        }
        const nextPath = node.title ? [...pathArr, String(node.title).trim()] : pathArr;
        for (const ch of node.children || []) walk(ch, nextPath);
      };
      walk(root, []);
    }
    return map;
  }, [customTopicsTree]);

  const stockByCode = useMemo(() => {
    const map = new Map();
    for (const s of stocks) {
      const code = String(s?.code || "").replace(/\D/g, "").padStart(6, "0").slice(-6);
      if (code && code !== "000000") map.set(code, s);
    }
    return map;
  }, [stocks]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        if (classifyTarget) {
          if (!submitting) closeClassifyModal();
        } else if (selectedStock) {
          setSelectedStock(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [classifyTarget, selectedStock, submitting]);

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
    const readSeen = () => {
      try { return new Set(JSON.parse(sessionStorage.getItem("fbIntradaySeenEvents") || "[]")); }
      catch { return new Set(); }
    };
    const writeSeen = (set) => {
      try { sessionStorage.setItem("fbIntradaySeenEvents", JSON.stringify([...set].slice(-120))); } catch {}
    };
    let cancelled = false;
    const poll = () => {
      fetch("/api/first-board/intraday-monitor", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (cancelled || !j?.events?.length) return;
          const seen = readSeen();
          const fresh = j.events.filter((ev) => ev?.eventId && !seen.has(ev.eventId));
          if (!fresh.length) return;
          for (const ev of fresh) seen.add(ev.eventId);
          writeSeen(seen);
          setIntradayToasts((prev) => [...fresh.slice(0, 3), ...prev].slice(0, 4));
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    loadFirstBoards("");
    fetch("/api/first-board/ai-classify", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j) setAiStatus(j); })
      .catch(() => {});
  }, []);

  async function handleAiClassify() {
    if (aiClassifying) return;
    setAiClassifying(true);
    setError("");
    setNotice("");
    try {
      const targetDate = date || data?.date || "";
      const res = await fetch("/api/first-board/ai-classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: targetDate, onlyUnclassified: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      if (json.balanceInfo) setAiStatus((prev) => ({ ...(prev || {}), ...json.balanceInfo, quotaWarning: json.quotaWarning || json.balanceInfo.quotaWarning }));
      const bits = [`已处理 ${json.processedCount ?? 0} 只未归类首板`];
      if (json.createdRoots?.length) bits.push(`新建题材：${json.createdRoots.join("、")}`);
      if (json.createdSubGroups?.length) bits.push(`新建子分组：${json.createdSubGroups.join("、")}`);
      if (json.syncedConcepts?.length) bits.push(`同步 ${json.syncedConcepts.length} 个概念全量成分`);
      if (json.balanceInfo?.totalBalance != null) bits.push(`DeepSeek 余额 ¥${Number(json.balanceInfo.totalBalance).toFixed(2)}`);
      setNotice(bits.join(" · "));
      await loadFirstBoards(targetDate, false);
      setClassifyVersion((v) => v + 1);
    } catch (err) {
      setError(err.message || "AI 智能归类失败");
    } finally {
      setAiClassifying(false);
    }
  }

  function openClassifyModal(stock) {
    setClassifyTarget(stock);
    setModalTopicId("");
    setModalSubNodeId("");
    setModalNewTitle("");
    setModalError("");
  }

  function closeClassifyModal() {
    setClassifyTarget(null);
    setModalTopicId("");
    setModalSubNodeId("");
    setModalNewTitle("");
    setModalError("");
  }

  function applyDataWithAnchor(updater) {
    const anchorEl = unclassifiedCardRef.current;
    const prevTop = anchorEl ? anchorEl.getBoundingClientRect().top : null;
    const scrollParent = anchorEl ? findScrollParent(anchorEl) : null;
    setData(updater);
    if (anchorEl && prevTop !== null) {
      window.requestAnimationFrame(() => {
        if (!unclassifiedCardRef.current) return;
        const nextTop = unclassifiedCardRef.current.getBoundingClientRect().top;
        const delta = nextTop - prevTop;
        if (Math.abs(delta) > 0.5) {
          if (scrollParent) scrollParent.scrollTop += delta;
          else window.scrollBy(0, delta);
        }
      });
    }
  }

  async function handleConfirmClassify() {
    if (!classifyTarget) return;
    const isNew = modalTopicId === NEW_TOPIC_VALUE;
    if (!modalTopicId) {
      setModalError("请先选择一个目标题材，或点击「+ 新建题材」");
      return;
    }
    if (isNew && !modalNewTitle.trim()) {
      setModalError("请输入新题材名称");
      return;
    }

    const target = classifyTarget;
    setSubmitting(true);
    setModalError("");
    setNotice("");
    try {
      const res = await fetch("/api/first-board", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "classify",
          code: target.code,
          name: target.name,
          topicId: isNew ? "" : modalTopicId,
          subNodeId: isNew ? "" : modalSubNodeId || "",
          newTopicTitle: isNew ? modalNewTitle.trim() : "",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);

      const matchedSubPath = json.destSubPath || json.destTitle || "";
      const topicHit = {
        topicId: json.topicId,
        topicTitle: json.topicTitle,
        subPath: matchedSubPath,
      };

      let updatedSelected = null;
      applyDataWithAnchor((prev) => {
        if (!prev) return prev;
        const prevUnclassified = prev.unclassifiedStocks || [];
        const removedStock = prevUnclassified.find((s) => s.code === target.code);
        const nextUnclassified = prevUnclassified.filter((s) => s.code !== target.code);
        const wasUnclassified = Boolean(removedStock);

        const baseStock = removedStock || target;
        const existingTopics = Array.isArray(baseStock.topics) ? baseStock.topics : [];
        const hasTopicHit = existingTopics.some((t) => t.topicId === json.topicId);
        const nextTopics = hasTopicHit
          ? existingTopics.map((t) => (t.topicId === json.topicId ? { ...t, subPath: matchedSubPath || t.subPath } : t))
          : [...existingTopics, topicHit];

        const nextStock = {
          ...baseStock,
          topics: nextTopics,
          matchedSubPath,
          inUnclassifiedTopicNode: false,
        };
        if (selectedStock?.code === target.code) updatedSelected = nextStock;

        const nextGroups = (prev.classifiedGroups || []).map((g) => ({
          ...g,
          stocks: [...(g.stocks || [])],
        }));
        let group = nextGroups.find((g) => g.topicId === json.topicId);
        if (!group) {
          group = {
            topicId: json.topicId,
            topicTitle: json.topicTitle,
            count: 0,
            totalAmountYi: 0,
            stocks: [],
          };
          nextGroups.push(group);
        }
        if (!group.stocks.some((s) => s.code === target.code)) {
          group.stocks.push(nextStock);
          group.stocks.sort((a, b) => (b.amount || 0) - (a.amount || 0));
        }
        group.count = group.stocks.length;
        group.totalAmountYi = Number(group.stocks.reduce((sum, s) => sum + (s.amountYi || 0), 0).toFixed(2));
        nextGroups.sort((a, b) => b.count - a.count || b.totalAmountYi - a.totalAmountYi);

        const nextContinuous = (prev.continuousBoards || []).map((s) =>
          s.code === target.code ? { ...s, topics: nextTopics, inUnclassifiedTopicNode: false } : s,
        );

        const prevSummary = prev.summary || {};
        return {
          ...prev,
          topicOptions: Array.isArray(json.topicOptions) ? json.topicOptions : prev.topicOptions,
          classifiedGroups: nextGroups,
          unclassifiedStocks: nextUnclassified,
          continuousBoards: nextContinuous,
          summary: {
            ...prevSummary,
            classifiedCount: (prevSummary.classifiedCount ?? 0) + (wasUnclassified ? 1 : 0),
            classifiedTopicCount: nextGroups.length,
            unclassifiedCount: nextUnclassified.length,
          },
        };
      });

      if (updatedSelected) setSelectedStock(updatedSelected);
      loadCustomTopicsTree();
      setNotice(
        `已将 ${target.name}(${target.code}) 归类至「${json.topicTitle}${json.destTitle ? ` / ${json.destTitle}` : ""}」`,
      );
      closeClassifyModal();
    } catch (err) {
      setModalError(err.message || "归类失败");
    } finally {
      setSubmitting(false);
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
      const parkedSet = new Set(
        Array.isArray(json.parkedCodes) ? json.parkedCodes : list.map((s) => s.code),
      );
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          unclassifiedStocks: (prev.unclassifiedStocks || []).map((s) =>
            parkedSet.has(s.code) ? { ...s, inUnclassifiedTopicNode: true } : s,
          ),
        };
      });
      if (selectedStock && parkedSet.has(selectedStock.code)) {
        setSelectedStock((prev) => (prev ? { ...prev, inUnclassifiedTopicNode: true } : prev));
      }
      setNotice(
        json.addedCount > 0
          ? `已同步 ${json.addedCount} 只股票到自定义题材库的「未分类题材库」`
          : "当前所有未分类首板都已在「未分类题材库」中",
      );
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
    const hay = `${s.code} ${s.name} ${s.limitUpReason || ""} ${s.sectorHint || ""} ${(s.topics || []).map((t) => t.topicTitle).join(" ")}`.toLowerCase();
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

  const sidebarGroups = useMemo(() => {
    const q = sidebarTopicQuery.trim().toLowerCase();
    if (!q) return filteredGroups;
    return filteredGroups.filter((g) => g.topicTitle.toLowerCase().includes(q));
  }, [filteredGroups, sidebarTopicQuery]);

  const selectedGroup = useMemo(() => {
    if (!sidebarGroups.length) return null;
    return sidebarGroups.find((g) => g.topicId === activeTopicId) || sidebarGroups[0];
  }, [sidebarGroups, activeTopicId]);

  const summary = data?.summary;
  const topicOptions = data?.topicOptions || [];
  const activeSector = selectedStock ? stockByCode.get(selectedStock.code) : null;
  const activeAsOfDate = date || data?.date || "";
  const activeNormCode = selectedStock ? String(selectedStock.code || "").replace(/\D/g, "").padStart(6, "0").slice(-6) : "";
  const activePitReady = activeNormCode && pitTopicsState.code === activeNormCode && pitTopicsState.asOfDate === activeAsOfDate;
  const activeTopics = activePitReady && Array.isArray(pitTopicsState.topics)
    ? pitTopicsState.topics
    : (activeNormCode ? (stockTopicsMap.get(activeNormCode) || []) : []);

  useEffect(() => {
    if (!activeNormCode || !activeAsOfDate) {
      setPitTopicsState({ loading: false, code: "", asOfDate: "", topics: null, autoFilled: false });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setPitTopicsState({ loading: true, code: activeNormCode, asOfDate: activeAsOfDate, topics: null, autoFilled: false });
    fetch(`/api/first-board/ai-classify?code=${encodeURIComponent(activeNormCode)}&asOfDate=${encodeURIComponent(activeAsOfDate)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j?.ok) return;
        setPitTopicsState({
          loading: false,
          code: activeNormCode,
          asOfDate: activeAsOfDate,
          topics: Array.isArray(j.topics) ? j.topics : [],
          autoFilled: Boolean(j.autoFilled),
        });
        if (j.autoFilled) {
          loadFirstBoards(activeAsOfDate);
          loadCustomTopicsTree();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPitTopicsState({ loading: false, code: activeNormCode, asOfDate: activeAsOfDate, topics: null, autoFilled: false });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeNormCode, activeAsOfDate, classifyVersion]);
  const unsyncedCount = (data?.unclassifiedStocks || []).filter((s) => !s.inUnclassifiedTopicNode).length;

  const modalTopic = topicOptions.find((t) => t.id === modalTopicId);
  const modalIsNew = modalTopicId === NEW_TOPIC_VALUE;
  const modalSector = classifyTarget ? stockByCode.get(classifyTarget.code) : null;

  return (
    <div
      style={{
        height: "100dvh",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "#f4f6fb",
        color: "#1c2b43",
        boxSizing: "border-box",
      }}
    >
      {/* Top full-width bar (matches TopicLibrary) */}
      <header
        style={{
          height: 54,
          background: "#fff",
          borderBottom: "1px solid #dfe5f0",
          padding: "0 18px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          {typeof onExit === "function" && (
            <>
              <button
                type="button"
                onClick={onExit}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 10px",
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "#40526f",
                  fontSize: 14,
                  fontWeight: 500,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                <ArrowLeft size={16} />
                返回分类库
              </button>
              <span style={{ width: 1, height: 18, background: "#dfe5f0", flexShrink: 0 }} />
            </>
          )}
          <Flame size={18} color="#dc2626" style={{ flexShrink: 0 }} />
          <strong style={{ fontSize: 16, color: "#0f172a", whiteSpace: "nowrap" }}>首板展示 · 按题材库归类</strong>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "nowrap" }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, color: "#475569", whiteSpace: "nowrap" }}>
            <span>交易日</span>
            <input
              type="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                if (e.target.value) loadFirstBoards(e.target.value, false);
              }}
              style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 13 }}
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
              whiteSpace: "nowrap",
            }}
          >
            <RefreshCw size={14} />
            {refreshing ? "正在刷新…" : "刷新当日行情"}
          </button>
          <button
            type="button"
            disabled={loading || refreshing || aiClassifying}
            onClick={handleAiClassify}
            title="每日收盘后（15:20 / 16:05）及回测时均会自动运行 AI 归类，此处仅用于随时手动补扫"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              borderRadius: 8,
              border: "1px solid #c7d2fe",
              background: aiClassifying ? "#e0e7ff" : "#eef2ff",
              color: "#3730a3",
              fontWeight: 600,
              fontSize: 13,
              cursor: aiClassifying ? "wait" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <Sparkles size={14} />
            {aiClassifying ? "自动补扫中…" : "手动补齐归类"}
          </button>
        </div>
      </header>

      {/* Main full-width scrollable workspace */}
      <section style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "16px 22px 40px", display: "grid", gap: 14, alignContent: "start", boxSizing: "border-box" }}>
        <div
          style={{
            background: "#fff",
            border: "1px solid #dfe5f0",
            borderRadius: 12,
            padding: "12px 16px",
            display: "grid",
            gap: 10,
          }}
        >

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
              { key: "watch-score", label: "一进二观察评分" },
              { key: "buy-score", label: "一进二买入评分" },
              { key: "bull-bear", label: "板块多空标杆" },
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
            {viewMode !== "watch-score" && viewMode !== "buy-score" && viewMode !== "bull-bear" && (
              <>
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
              </>
            )}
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
                boxSizing: "border-box",
              }}
            />
          </div>
        </div>
        </div>

      {aiStatus?.quotaWarning && (
        <div
          role="alert"
          style={{
            padding: "10px 14px",
            borderRadius: 10,
            background: aiStatus.quotaWarning.level === "error" ? "#fef2f2" : "#fffbeb",
            border: aiStatus.quotaWarning.level === "error" ? "1px solid #fecaca" : "1px solid #fcd34d",
            color: aiStatus.quotaWarning.level === "error" ? "#b91c1c" : "#92400e",
            fontSize: 13,
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontWeight: 600,
          }}
        >
          <AlertTriangle size={15} />
          <span>{aiStatus.quotaWarning.message}</span>
        </div>
      )}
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

      {viewMode === "watch-score" ? (
        <FirstBoardWatchScore
          key={`ws-${classifyVersion}`}
          date={date || data?.date || ""}
          keyword={keyword}
          selectedCode={selectedStock?.code || ""}
          onSelectStock={setSelectedStock}
          onOpenBullBear={(code) => {
            setBullBearFocusCode(code);
            setViewMode("bull-bear");
          }}
        />
      ) : viewMode === "buy-score" ? (
        <FirstBoardBuyScore
          key={`bs-${classifyVersion}`}
          date={date || data?.date || ""}
          keyword={keyword}
          selectedCode={selectedStock?.code || ""}
          onSelectStock={setSelectedStock}
          onTopicsUpdated={() => {
            loadFirstBoards(date || data?.date || "");
            loadCustomTopicsTree();
          }}
          onOpenBullBear={(code) => {
            setBullBearFocusCode(code);
            setViewMode("bull-bear");
          }}
        />
      ) : viewMode === "bull-bear" ? (
        <SectorBullBearPanel
          key={`bb-${classifyVersion}`}
          date={date || data?.date || ""}
          focusCode={bullBearFocusCode}
          onClearFocus={() => setBullBearFocusCode("")}
          selectedCode={selectedStock?.code || ""}
          onSelectStock={setSelectedStock}
        />
      ) : loading ? (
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
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "248px minmax(0, 1fr)",
                    background: "#fff",
                    border: "1px solid #dfe5f0",
                    borderRadius: 12,
                    overflow: "hidden",
                    minHeight: 280,
                  }}
                >
                  {/* 左侧题材侧边栏（对齐自定义题材库视觉） */}
                  <aside
                    aria-label="已归类题材侧边栏"
                    style={{
                      borderRight: "1px solid #dfe5f0",
                      background: "#fafbfe",
                      display: "flex",
                      flexDirection: "column",
                      minWidth: 0,
                    }}
                  >
                    <div
                      style={{
                        padding: "10px 12px 8px",
                        borderBottom: "1px solid #eef2f6",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 13,
                        color: "#1c2b43",
                      }}
                    >
                      <strong>已归类题材</strong>
                      <span style={{ color: "#647490", fontSize: 12 }}>{filteredGroups.length}</span>
                    </div>
                    <div style={{ padding: "8px 10px" }}>
                      <div style={{ position: "relative" }}>
                        <Search size={13} style={{ position: "absolute", left: 8, top: 8, color: "#94a3b8" }} />
                        <input
                          value={sidebarTopicQuery}
                          onChange={(e) => setSidebarTopicQuery(e.target.value)}
                          placeholder="搜索题材"
                          style={{
                            width: "100%",
                            padding: "5px 8px 5px 26px",
                            borderRadius: 7,
                            border: "1px solid #dfe5f0",
                            background: "#fff",
                            fontSize: 12.5,
                            boxSizing: "border-box",
                            outline: "none",
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ overflowY: "auto", maxHeight: 420, padding: "2px 8px 10px", display: "grid", gap: 2, alignContent: "start" }}>
                      {sidebarGroups.length === 0 ? (
                        <div style={{ padding: "16px 8px", textAlign: "center", color: "#647490", fontSize: 12 }}>
                          未找到匹配题材
                        </div>
                      ) : (
                        sidebarGroups.map((group, idx) => {
                          const isSelected = selectedGroup?.topicId === group.topicId;
                          const dotColor = topicDotColor(group.topicTitle);
                          return (
                            <button
                              key={group.topicId}
                              type="button"
                              onClick={() => setActiveTopicId(group.topicId)}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                width: "100%",
                                padding: "8px 10px",
                                borderRadius: 8,
                                border: "none",
                                background: isSelected ? "#edf2ff" : "transparent",
                                color: isSelected ? "#3656c6" : "#1c2b43",
                                fontWeight: isSelected ? 600 : 500,
                                fontSize: 13.5,
                                cursor: "pointer",
                                textAlign: "left",
                              }}
                            >
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                                <span
                                  aria-hidden="true"
                                  style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: "50%",
                                    background: dotColor,
                                    flexShrink: 0,
                                  }}
                                />
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {group.topicTitle}
                                </span>
                              </span>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: isSelected ? "#3656c6" : "#647490",
                                  flexShrink: 0,
                                  fontVariantNumeric: "tabular-nums",
                                }}
                              >
                                {group.filteredCount} 只
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </aside>

                  {/* 右侧股票列表（沿用原有表格设计） */}
                  <div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
                    {selectedGroup ? (
                      <>
                        <div
                          style={{
                            padding: "11px 16px",
                            background: "#f8fafc",
                            borderBottom: "1px solid #e2e8f0",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 700, color: "#0f172a", fontSize: 15 }}>
                            <span
                              aria-hidden="true"
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: "50%",
                                background: topicDotColor(selectedGroup.topicTitle),
                                flexShrink: 0,
                              }}
                            />
                            {selectedGroup.topicTitle}
                          </div>
                          <div style={{ fontSize: 12.5, color: "#475569", display: "flex", gap: 12 }}>
                            <span>
                              首板 <b style={{ color: "#dc2626" }}>{selectedGroup.filteredCount}</b> 只
                            </span>
                            <span>
                              成交额 <b>{fmtNum(selectedGroup.filteredAmountYi)}</b> 亿
                            </span>
                          </div>
                        </div>
                        <div style={{ overflowX: "auto", maxHeight: 460, overflowY: "auto" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                            <thead>
                              <tr style={{ color: "#64748b", borderBottom: "1px solid #f1f5f9", textAlign: "right", position: "sticky", top: 0, background: "#fff" }}>
                                <th style={{ padding: "8px 14px", textAlign: "left" }}>股票</th>
                                <th style={{ padding: "8px 8px", textAlign: "center" }}>板块</th>
                                <th style={{ padding: "8px 8px" }}>涨幅</th>
                                <th style={{ padding: "8px 8px" }}>最新价</th>
                                <th style={{ padding: "8px 14px" }}>成交额(亿)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedGroup.stocks.map((s) => {
                                const b = boardBadgeStyle(s.limitType);
                                return (
                                  <tr key={`${selectedGroup.topicId}-${s.code}`} style={{ borderBottom: "1px solid #f8fafc", textAlign: "right" }}>
                                    <td style={{ padding: "8px 14px", textAlign: "left" }}>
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
                                      {s.limitUpReason && (
                                        <div style={{ color: "#1e40af", fontSize: 11.5, fontWeight: 500, marginTop: 2 }}>
                                          {s.limitUpReason}
                                        </div>
                                      )}
                                      {(s.matchedSubPath || s.sectorHint) && (
                                        <div style={{ color: "#94a3b8", fontSize: 11, marginTop: 1 }}>
                                          {[s.matchedSubPath, s.sectorHint].filter(Boolean).join(" · ")}
                                        </div>
                                      )}
                                    </td>
                                    <td style={{ padding: "8px 8px", textAlign: "center" }}>
                                      <span style={{ padding: "1px 6px", borderRadius: 999, background: b.bg, color: b.fg, border: `1px solid ${b.border}`, fontSize: 11, fontWeight: 600 }}>
                                        {s.limitType}
                                      </span>
                                    </td>
                                    <td style={{ padding: "8px 8px", color: "#dc2626", fontWeight: 600 }}>+{fmtNum(s.changePct)}%</td>
                                    <td style={{ padding: "8px 8px" }}>{fmtNum(s.price)}</td>
                                    <td style={{ padding: "8px 14px" }}>{fmtNum(s.amountYi)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </>
                    ) : (
                      <div style={{ padding: 28, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                        请在左侧选择一个题材查看对应首板股票。
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Unclassified Topic Library */}
          {viewMode !== "classified" && (
            <div ref={unclassifiedCardRef} style={{ background: "#fff", border: "1px solid #f59e0b", borderRadius: 12, overflow: "hidden", maxWidth: "100%" }}>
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
                  boxSizing: "border-box",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Inbox size={17} color="#b45309" />
                  <strong style={{ color: "#92400e", fontSize: 15 }}>未分类题材库（待分类）</strong>
                  <span style={{ padding: "1px 8px", borderRadius: 999, background: "#fef3c7", color: "#92400e", border: "1px solid #f59e0b", fontSize: 12, fontWeight: 600 }}>
                    {filteredUnclassified.length} 只
                  </span>
                  <span style={{ fontSize: 12, color: "#92400e", opacity: 0.85 }}>
                    点击股票旁「归类」弹窗选择目标题材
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
                      maxWidth: "100%",
                      whiteSpace: "normal",
                      lineHeight: 1.3,
                      cursor: parking || unsyncedCount === 0 ? "default" : "pointer",
                    }}
                  >
                    <FolderPlus size={14} style={{ flexShrink: 0 }} />
                    {parking
                      ? "同步中…"
                      : unsyncedCount === 0
                        ? "已全部同步至「未分类题材库」"
                        : `同步至「未分类题材库」(${unsyncedCount})`}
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
                        <th style={{ padding: "8px 12px", textAlign: "left" }}>代码 / 名称 / 操作</th>
                        <th style={{ padding: "8px 10px", textAlign: "left" }}>异动解读</th>
                        <th style={{ padding: "8px 10px", textAlign: "left" }}>产业分类参考</th>
                        <th style={{ padding: "8px 8px", textAlign: "center" }}>板块</th>
                        <th style={{ padding: "8px 8px" }}>涨幅</th>
                        <th style={{ padding: "8px 8px" }}>最新价</th>
                        <th style={{ padding: "8px 14px" }}>成交额(亿)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUnclassified.map((s) => {
                        const b = boardBadgeStyle(s.limitType);
                        const isActiveModal = classifyTarget?.code === s.code;
                        const isHovered = hoveredCode === s.code;
                        return (
                          <tr
                            key={s.code}
                            onMouseEnter={() => setHoveredCode(s.code)}
                            onMouseLeave={() => setHoveredCode("")}
                            style={{
                              borderBottom: "1px solid #f1f5f9",
                              textAlign: "right",
                              background: isActiveModal ? "#eff6ff" : isHovered ? "#f8fafc" : "#fff",
                              transition: "background 0.12s ease",
                            }}
                          >
                            <td style={{ padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" }}>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                                <button
                                  type="button"
                                  onClick={() => openClassifyModal(s)}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    padding: "3px 9px",
                                    borderRadius: 6,
                                    border: isActiveModal ? "1px solid #1d4ed8" : "1px solid #2563eb",
                                    background: isActiveModal ? "#1d4ed8" : "#eff6ff",
                                    color: isActiveModal ? "#fff" : "#1d4ed8",
                                    fontSize: 12,
                                    fontWeight: 600,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Tag size={12} />
                                  归类
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSelectedStock(s)}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    padding: 0,
                                    color: "#0f172a",
                                    fontWeight: 600,
                                    cursor: "pointer",
                                    textDecoration: "underline",
                                    textDecorationColor: "#cbd5e1",
                                    textUnderlineOffset: 3,
                                  }}
                                >
                                  {s.name}
                                </button>
                                <span style={{ fontFamily: "monospace", color: "#64748b", fontSize: 12 }}>{s.code}</span>
                                {s.inUnclassifiedTopicNode && (
                                  <span
                                    style={{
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
                              </div>
                            </td>
                            <td style={{ padding: "8px 10px", textAlign: "left", maxWidth: 290 }}>
                              {renderReasonTags(s.limitUpReason)}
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
                            <td style={{ padding: "8px 14px" }}>{fmtNum(s.amountYi)}</td>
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

      {/* Centered Classify Modal */}
      {classifyTarget && (() => {
        const b = boardBadgeStyle(classifyTarget.limitType);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="归类至自定义题材库"
            onClick={(e) => {
              if (e.target === e.currentTarget && !submitting) closeClassifyModal();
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
            <div
              style={{
                width: "100%",
                maxWidth: 540,
                background: "#fff",
                borderRadius: 14,
                border: "1px solid #cbd5e1",
                boxShadow: "0 20px 50px rgba(15, 23, 42, 0.25)",
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
                maxHeight: "90vh",
              }}
            >
              {/* Modal Header */}
              <div
                style={{
                  padding: "14px 18px",
                  background: "#f8fafc",
                  borderBottom: "1px solid #e2e8f0",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 12,
                }}
              >
                <div style={{ display: "grid", gap: 6 }}>
                  <div style={{ fontSize: 12, color: "#64748b", fontWeight: 500 }}>归类至自定义题材库</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 20, color: "#0f172a" }}>{classifyTarget.name}</strong>
                    <span style={{ fontFamily: "monospace", fontSize: 14, color: "#475569", background: "#e2e8f0", padding: "1px 6px", borderRadius: 5 }}>
                      {classifyTarget.code}
                    </span>
                    <span style={{ padding: "2px 7px", borderRadius: 999, background: b.bg, color: b.fg, border: `1px solid ${b.border}`, fontSize: 11.5, fontWeight: 700 }}>
                      {classifyTarget.limitType}
                    </span>
                    <span style={{ color: "#dc2626", fontWeight: 700, fontSize: 14 }}>+{fmtNum(classifyTarget.changePct)}%</span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "#475569", display: "flex", gap: 12, flexWrap: "wrap" }}>
                    <span>最新价 <b>{fmtNum(classifyTarget.price)}</b></span>
                    <span>成交额 <b>{fmtNum(classifyTarget.amountYi)}</b> 亿</span>
                    {classifyTarget.sectorHint && <span>产业参考：{classifyTarget.sectorHint}</span>}
                  </div>
                  {classifyTarget.limitUpReason && (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 12 }}>
                      <span style={{ color: "#475569", fontWeight: 600 }}>异动解读：</span>
                      {renderReasonTags(classifyTarget.limitUpReason)}
                    </div>
                  )}
                  {modalSector?.product_tags?.length > 0 && (
                    <div style={{ fontSize: 11.5, color: "#64748b" }}>
                      产品标签：{modalSector.product_tags.slice(0, 6).join("、")}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={closeClassifyModal}
                  aria-label="关闭弹窗"
                  style={{
                    background: "#fff",
                    border: "1px solid #cbd5e1",
                    borderRadius: 8,
                    padding: 5,
                    cursor: submitting ? "default" : "pointer",
                    color: "#475569",
                    display: "inline-flex",
                  }}
                >
                  <X size={16} />
                </button>
              </div>

              {/* Modal Body */}
              <div style={{ padding: "16px 18px", display: "grid", gap: 16, overflowY: "auto" }}>
                <div style={{ display: "grid", gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#1e293b" }}>选择目标题材</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {topicOptions.map((t) => {
                      const active = modalTopicId === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setModalTopicId(t.id);
                            setModalSubNodeId("");
                            setModalError("");
                          }}
                          style={{
                            padding: "6px 12px",
                            borderRadius: 8,
                            border: active ? "1px solid #2563eb" : "1px solid #cbd5e1",
                            background: active ? "#2563eb" : "#fff",
                            color: active ? "#fff" : "#334155",
                            fontSize: 13,
                            fontWeight: active ? 600 : 500,
                            cursor: "pointer",
                          }}
                        >
                          {t.title}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        setModalTopicId(NEW_TOPIC_VALUE);
                        setModalSubNodeId("");
                        setModalError("");
                      }}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "6px 12px",
                        borderRadius: 8,
                        border: modalIsNew ? "1px solid #166534" : "1px dashed #64748b",
                        background: modalIsNew ? "#166534" : "#f8fafc",
                        color: modalIsNew ? "#fff" : "#334155",
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <Plus size={14} /> 新建题材
                    </button>
                  </div>
                </div>

                {modalIsNew && (
                  <div style={{ display: "grid", gap: 6 }}>
                    <label style={{ fontSize: 13, fontWeight: 600, color: "#1e293b" }}>新题材名称</label>
                    <input
                      autoFocus
                      value={modalNewTitle}
                      onChange={(e) => {
                        setModalNewTitle(e.target.value);
                        setModalError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !submitting) handleConfirmClassify();
                      }}
                      placeholder="例如：网络安全、环保、低空经济…"
                      style={{
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "1px solid #94a3b8",
                        fontSize: 13.5,
                      }}
                    />
                  </div>
                )}

                {!modalIsNew && modalTopic && modalTopic.subfolders.length > 0 && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "#1e293b" }}>
                      选择子分组（可选，默认放在「{modalTopic.title}」根层级）
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                      <button
                        type="button"
                        onClick={() => setModalSubNodeId("")}
                        style={{
                          padding: "5px 10px",
                          borderRadius: 7,
                          border: modalSubNodeId === "" ? "1px solid #0f172a" : "1px solid #cbd5e1",
                          background: modalSubNodeId === "" ? "#0f172a" : "#fff",
                          color: modalSubNodeId === "" ? "#fff" : "#475569",
                          fontSize: 12.5,
                          cursor: "pointer",
                        }}
                      >
                        根层级
                      </button>
                      {modalTopic.subfolders.map((sub) => {
                        const active = modalSubNodeId === sub.id;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => setModalSubNodeId(sub.id)}
                            style={{
                              padding: "5px 10px",
                              borderRadius: 7,
                              border: active ? "1px solid #0f172a" : "1px solid #cbd5e1",
                              background: active ? "#0f172a" : "#fff",
                              color: active ? "#fff" : "#475569",
                              fontSize: 12.5,
                              cursor: "pointer",
                            }}
                          >
                            {sub.path}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {modalError && (
                  <div role="alert" style={{ padding: "8px 12px", borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 12.5 }}>
                    {modalError}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div
                style={{
                  padding: "12px 18px",
                  background: "#f8fafc",
                  borderTop: "1px solid #e2e8f0",
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  disabled={submitting}
                  onClick={closeClassifyModal}
                  style={{
                    padding: "7px 16px",
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                    background: "#fff",
                    color: "#334155",
                    fontSize: 13,
                    fontWeight: 500,
                    cursor: submitting ? "default" : "pointer",
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting || !modalTopicId || (modalIsNew && !modalNewTitle.trim())}
                  onClick={handleConfirmClassify}
                  style={{
                    padding: "7px 18px",
                    borderRadius: 8,
                    border: "none",
                    background:
                      submitting || !modalTopicId || (modalIsNew && !modalNewTitle.trim()) ? "#94a3b8" : "#166534",
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor:
                      submitting || !modalTopicId || (modalIsNew && !modalNewTitle.trim()) ? "default" : "pointer",
                  }}
                >
                  {submitting ? "保存中…" : "确认归类"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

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
              {(selectedStock.topics || []).length === 0 &&
                (data?.unclassifiedStocks || []).some((u) => u.code === selectedStock.code) && (
                  <button
                    type="button"
                    onClick={() => openClassifyModal(selectedStock)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      marginBottom: 12,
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
                    <Tag size={14} /> 归类到自定义题材库
                  </button>
                )}
              <StockDays code={selectedStock.code} day={data?.date || date} quote={selectedStock} />
              <div style={{ marginTop: 14, padding: 12, borderRadius: 8, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 12.5, display: "grid", gap: 8 }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <strong>所属大题材{activeAsOfDate ? `（截至 ${activeAsOfDate}）` : ""}：</strong>
                  {pitTopicsState.loading && activeNormCode === pitTopicsState.code ? (
                    <span style={{ color: "#64748b", fontSize: 12 }}>检索截至 {activeAsOfDate} 异动题材…</span>
                  ) : activeTopics.length > 0 ? (
                    activeTopics.map((t, idx) => (
                      <span
                        key={`${t.topicTitle}-${t.subPath}-${idx}`}
                        title={t.reason ? `${t.signalDate || ""} 同花顺异动：${t.reason}` : undefined}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: "#eff6ff",
                          border: "1px solid #bfdbfe",
                          color: "#1d4ed8",
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        <span>{t.subPath ? `${t.topicTitle} / ${t.subPath}` : t.topicTitle}</span>
                        {t.signalDate && (
                          <span style={{ fontSize: 10.5, fontWeight: 500, color: "#3b82f6", opacity: 0.9 }}>
                            {t.signalDate.slice(5)}异动
                          </span>
                        )}
                      </span>
                    ))
                  ) : (
                    <>
                      <span style={{ color: "#94a3b8" }}>
                        {activeAsOfDate ? `截至 ${activeAsOfDate} 暂无异动归类` : "暂未归入自定义题材"}
                      </span>
                      <button
                        type="button"
                        onClick={() => openClassifyModal(selectedStock)}
                        style={{
                          padding: "1px 8px",
                          borderRadius: 6,
                          border: "1px solid #bfdbfe",
                          background: "#fff",
                          color: "#2563eb",
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        去归类
                      </button>
                    </>
                  )}
                </div>
                {activeSector && (
                  <div style={{ borderTop: "1px dashed #e2e8f0", paddingTop: 7 }}>
                    <div>
                      <strong>产业分类：</strong>
                      {(activeSector.classifications || [])
                        .map((c) => [c.primary_sector, c.secondary_sector, ...(c.tertiary_sectors || [])].filter(Boolean).join(" / "))
                        .join("；") || activeSector.primary_sector || "未归类"}
                    </div>
                    {activeSector.product_tags?.length > 0 && (
                      <div style={{ marginTop: 5, color: "#475569" }}>
                        <strong>标签：</strong>
                        {activeSector.product_tags.join("、")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </aside>
        </>
      )}
      </section>
      {intradayToasts.length > 0 && (
        <div className="fbbs-toast-stack" role="status" aria-live="polite">
          {intradayToasts.map((ev) => (
            <div key={ev.eventId} className="fbbs-toast">
              <div className="fbbs-toast-head">
                <span>⚡ 盘中弱转强新信号 · {ev.timeLabel || ""}</span>
                <button
                  type="button"
                  className="fbbs-toast-close"
                  aria-label="关闭提示"
                  onClick={() => setIntradayToasts((prev) => prev.filter((t) => t.eventId !== ev.eventId))}
                >
                  <X size={14} />
                </button>
              </div>
              <div
                className="fbbs-toast-body"
                onClick={() => {
                  setSelectedStock({ code: ev.code, name: ev.name, changePct: ev.pct });
                  setIntradayToasts((prev) => prev.filter((t) => t.eventId !== ev.eventId));
                }}
              >
                <div>
                  <b>{ev.name}</b> <span style={{ color: "#64748b", fontSize: 11.5 }}>{ev.code}</span>{" "}
                  <b style={{ color: ev.grade === "S" ? "#be123c" : "#1d4ed8" }}>{ev.grade}级/{ev.totalScore}分</b>{" "}
                  <span style={{ color: ev.pct >= 0 ? "#dc2626" : "#16a34a", fontWeight: 700 }}>
                    {ev.pct >= 0 ? `+${ev.pct}%` : `${ev.pct}%`}
                  </span>
                </div>
                <div style={{ color: "#475569", fontSize: 11.5, marginTop: 2 }}>{ev.summary}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
