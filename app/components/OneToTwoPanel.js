"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Flame, Search, X, Zap } from "lucide-react";
import { StockDays } from "./TopicQuotes";
import FirstBoardBuyScore from "./FirstBoardBuyScore";
import FirstBoardWatchScore from "./FirstBoardWatchScore";
import SectorBullBearPanel from "./SectorBullBearPanel";
import "./firstBoardBuyScore.css";

function normCode(raw) {
  return String(raw || "").replace(/\D/g, "").padStart(6, "0").slice(-6);
}

export default function OneToTwoPanel({ stocks = [], onExit, onOpenFirstBoard }) {
  const [activeTab, setActiveTab] = useState("buy-score"); // buy-score | watch-score | bull-bear
  const [date, setDate] = useState("");
  const [latestDate, setLatestDate] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selectedStock, setSelectedStock] = useState(null);
  const [bullBearFocusCode, setBullBearFocusCode] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [pitTopicsState, setPitTopicsState] = useState({
    loading: false,
    code: "",
    asOfDate: "",
    topics: null,
    autoFilled: false,
  });
  const [intradayToasts, setIntradayToasts] = useState([]);

  const stockByCode = useMemo(() => {
    const map = new Map();
    for (const s of stocks) {
      const code = normCode(s?.code);
      if (code && code !== "000000") map.set(code, s);
    }
    return map;
  }, [stocks]);

  // 初始化默认最新交易日（不强绑日期选择器，空字符串交由各接口自动取最新）
  useEffect(() => {
    fetch("/api/first-board/buy-score", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.signalDate) {
          setLatestDate(j.signalDate);
        } else if (j?.watchDate) {
          setLatestDate(j.watchDate);
        }
      })
      .catch(() => {});
  }, []);

  // 早盘 5 分钟监测新信号静默轮询 + 网页右上角提示框通知
  useEffect(() => {
    const readSeen = () => {
      try {
        return new Set(JSON.parse(sessionStorage.getItem("fbIntradaySeenEvents") || "[]"));
      } catch {
        return new Set();
      }
    };
    const writeSeen = (set) => {
      try {
        sessionStorage.setItem("fbIntradaySeenEvents", JSON.stringify([...set].slice(-120)));
      } catch {}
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

  // ESC 关闭右侧 K 线抽屉
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape" && selectedStock) setSelectedStock(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedStock]);

  const activeAsOfDate = date || latestDate || "";
  const activeNormCode = selectedStock ? normCode(selectedStock.code) : "";
  const activeSector = activeNormCode ? stockByCode.get(activeNormCode) : null;
  const activePitReady =
    activeNormCode &&
    pitTopicsState.code === activeNormCode &&
    pitTopicsState.asOfDate === activeAsOfDate;
  const activeTopics = activePitReady && Array.isArray(pitTopicsState.topics)
    ? pitTopicsState.topics
    : [];

  // 点开个股时自动拉取截至当前日期的点时大题材（无未来函数，缺失自动回溯 <= 当前日期的异动）
  useEffect(() => {
    if (!activeNormCode || !activeAsOfDate) {
      setPitTopicsState({ loading: false, code: "", asOfDate: "", topics: null, autoFilled: false });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setPitTopicsState({ loading: true, code: activeNormCode, asOfDate: activeAsOfDate, topics: null, autoFilled: false });
    fetch(
      `/api/first-board/ai-classify?code=${encodeURIComponent(activeNormCode)}&asOfDate=${encodeURIComponent(activeAsOfDate)}`,
      { cache: "no-store", signal: controller.signal },
    )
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
  }, [activeNormCode, activeAsOfDate, refreshKey]);

  return (
    <div
      style={{
        height: "100dvh",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "#f4f6fb",
        color: "#1c2b43",
      }}
    >
      {/* 顶部独立模块导航栏 */}
      <header
        style={{
          flexShrink: 0,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "10px 18px",
          background: "#fff",
          borderBottom: "1px solid #d8e0e8",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={onExit}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "6px 10px",
              borderRadius: 8,
              border: "1px solid #d8e0e8",
              background: "#fff",
              color: "#334155",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            <ArrowLeft size={14} /> 返回分类库
          </button>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800, fontSize: 16, color: "#0f172a" }}>
            <Zap size={18} color="#2563eb" />
            一进二
          </div>

          <div style={{ display: "inline-flex", background: "#f1f5f9", padding: 3, borderRadius: 9, gap: 3 }}>
            {[
              { key: "buy-score", label: "一进二买入评分" },
              { key: "watch-score", label: "一进二观察评分" },
              { key: "bull-bear", label: "板块多空标杆" },
            ].map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    padding: "5px 12px",
                    borderRadius: 7,
                    border: "none",
                    background: active ? "#2563eb" : "transparent",
                    color: active ? "#fff" : "#334155",
                    fontSize: 13,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "5px 10px",
              borderRadius: 8,
              border: "1px solid #d8e0e8",
              background: "#f8fafc",
            }}
          >
            <Search size={13} color="#64748b" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜代码/名称/题材…"
              style={{
                border: "none",
                background: "transparent",
                outline: "none",
                fontSize: 12.5,
                width: 150,
                color: "#0f172a",
              }}
            />
          </div>

          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            title="选择单日日期（留空默认最新交易日）"
            style={{
              padding: "5px 8px",
              borderRadius: 8,
              border: "1px solid #d8e0e8",
              background: "#fff",
              fontSize: 12.5,
              color: "#334155",
            }}
          />
          {date && (
            <button
              type="button"
              onClick={() => setDate("")}
              style={{
                padding: "5px 9px",
                borderRadius: 8,
                border: "1px solid #d8e0e8",
                background: "#fff",
                fontSize: 12,
                color: "#475569",
                cursor: "pointer",
              }}
            >
              回到最新
            </button>
          )}
          {onOpenFirstBoard && (
            <button
              type="button"
              onClick={onOpenFirstBoard}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "5px 10px",
                borderRadius: 8,
                border: "1px solid #cbd5e1",
                background: "#fff",
                color: "#334155",
                fontSize: 12.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <Flame size={13} color="#e11d48" /> 首板展示
            </button>
          )}
        </div>
      </header>

      {/* 主体内容区 */}
      <section style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "14px 18px 28px" }}>
        {activeTab === "buy-score" ? (
          <FirstBoardBuyScore
            key={`ott-bs-${refreshKey}`}
            date={date}
            keyword={keyword}
            selectedCode={selectedStock?.code || ""}
            onSelectStock={setSelectedStock}
            onTopicsUpdated={() => setRefreshKey((v) => v + 1)}
            onOpenBullBear={(code) => {
              setBullBearFocusCode(code);
              setActiveTab("bull-bear");
            }}
          />
        ) : activeTab === "watch-score" ? (
          <FirstBoardWatchScore
            key={`ott-ws-${refreshKey}`}
            date={date}
            keyword={keyword}
            selectedCode={selectedStock?.code || ""}
            onSelectStock={setSelectedStock}
            onOpenBullBear={(code) => {
              setBullBearFocusCode(code);
              setActiveTab("bull-bear");
            }}
          />
        ) : (
          <SectorBullBearPanel
            key={`ott-bb-${refreshKey}`}
            date={date}
            focusCode={bullBearFocusCode}
            onClearFocus={() => setBullBearFocusCode("")}
            selectedCode={selectedStock?.code || ""}
            onSelectStock={setSelectedStock}
          />
        )}
      </section>

      {/* 右侧 K 线抽屉（复用 StockDays + 点时大题材） */}
      {selectedStock && (
        <>
          <div
            className="tm-sheet-backdrop"
            onClick={() => setSelectedStock(null)}
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(15, 23, 42, 0.24)",
              zIndex: 60,
            }}
          />
          <aside
            className="tm-stock-sheet"
            style={{
              position: "fixed",
              top: 0,
              right: 0,
              bottom: 0,
              width: "min(460px, 94vw)",
              background: "#fff",
              borderLeft: "1px solid #d8e0e8",
              boxShadow: "-12px 0 36px rgba(15, 23, 42, 0.14)",
              zIndex: 61,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "12px 16px",
                borderBottom: "1px solid #e2e8f0",
              }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <strong style={{ fontSize: 16 }}>{selectedStock.name}</strong>
                <span style={{ color: "#64748b", fontSize: 12.5 }}>{activeNormCode}</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStock(null)}
                aria-label="关闭抽屉"
                style={{
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  color: "#64748b",
                  padding: 4,
                  display: "inline-flex",
                }}
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
              <StockDays code={selectedStock.code} day={activeAsOfDate} quote={selectedStock} />
              <div
                style={{
                  marginTop: 14,
                  padding: 12,
                  borderRadius: 8,
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  fontSize: 12.5,
                  display: "grid",
                  gap: 8,
                }}
              >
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
                    <span style={{ color: "#94a3b8" }}>
                      {activeAsOfDate ? `截至 ${activeAsOfDate} 暂无异动归类` : "暂未归入自定义题材"}
                    </span>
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

      {/* 右上角盘中弱转强提示框通知 */}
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
