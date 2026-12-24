import { useMemo, useState, useEffect, useRef, useLayoutEffect } from "react";
import {
  ChevronRight,
  ChevronDown,
  LayoutGrid,
  Network,
  Focus,
  Plus,
  Pencil,
  StickyNote,
  CalendarDays,
  FileText,
  ChevronsUpDown,
  ChevronsDownUp,
  CaseSensitive,
  Hash,
  X,
} from "lucide-react";
import { move } from "../lib/topicTree";
import { depthOf, foldTo, stockCounts } from "../lib/topicViews";
import { NodeQuote } from "./TopicQuotes";
import "./topicViews.css";

const storageKey = "stock-library.topic-views.v1";
const defaults = { mode: "board", large: false, code: false, topics: {} };
const empty = {};
export function useViewPrefs(topicId) {
  const [prefs, set] = useState(() => {
    if (typeof window === "undefined") return defaults;
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : defaults;
  });
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(prefs));
  }, [prefs]);
  const local = prefs.topics[topicId] || empty;
  function patch(values, global = {}) {
    set((prev) => ({
      ...prev,
      ...global,
      topics: { ...prev.topics, [topicId]: { ...prev.topics[topicId], ...values } },
    }));
  }
  return { prefs, local, patch };
}

export function ViewBar({
  prefs,
  patch,
  trail,
  enterFocus,
  exitFocus,
  selected,
  tree,
  folds,
  applyFolds,
  switchMode,
}) {
  const focused = trail.length > 0;
  const canFocus = selected?.node_type === "text";
  const depth = tree ? depthOf(tree) : 0;
  return (
    <>
      <div className="tv-bar">
        <div className="tv-switch">
          <button aria-pressed={!focused && prefs.mode === "board"} onClick={() => switchMode("board")}>
            <LayoutGrid size={15} />
            分组看板
          </button>
          <button aria-pressed={!focused && prefs.mode === "map"} onClick={() => switchMode("map")}>
            <Network size={15} />
            思维导图
          </button>
          <button
            aria-pressed={focused}
            disabled={!focused && !canFocus}
            title="双击分类进入专注模式"
            onClick={() => (focused ? exitFocus() : enterFocus(selected))}
          >
            <Focus size={15} />
            {focused ? "退出专注" : "专注模式"}
          </button>
        </div>
        <div className="tv-tools">
          {prefs.mode === "board" && !focused ? (
            <>
              <button aria-pressed={prefs.large} onClick={() => patch({}, { large: !prefs.large })}>
                <CaseSensitive size={17} />
                大字模式
              </button>
              <button aria-pressed={prefs.code} onClick={() => patch({}, { code: !prefs.code })}>
                <Hash size={14} />
                {prefs.code ? "隐藏代码" : "显示代码"}
              </button>
            </>
          ) : (
            <>
              <button disabled={!depth} onClick={() => applyFolds(foldTo(tree, Infinity, folds), tree)}>
                <ChevronsUpDown size={15} />
                全部展开
              </button>
              <button disabled={!depth} onClick={() => applyFolds(foldTo(tree, 0, folds), tree)}>
                <ChevronsDownUp size={15} />
                全部折叠
              </button>
              <select
                aria-label="展开至指定层级"
                disabled={!depth}
                value=""
                onChange={(e) => applyFolds(foldTo(tree, Number(e.target.value), folds), tree)}
              >
                <option disabled value="">
                  展开至层级
                </option>
                {Array.from({ length: depth }, (_, i) => (
                  <option value={i + 1} key={i}>
                    第 {i + 1} 层
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>
      {focused && (
        <nav className="tv-crumb" aria-label="专注路径">
          {trail.map((n, i) => (
            <span key={n.id}>
              {i > 0 && <ChevronRight size={14} />}
              <button
                aria-current={i === trail.length - 1 ? "page" : undefined}
                onClick={() => (i === 0 ? exitFocus(true) : enterFocus(n))}
              >
                {n.title}
              </button>
            </span>
          ))}
          <button title="退出专注" onClick={() => exitFocus()}>
            <X size={14} />
            Esc
          </button>
        </nav>
      )}
    </>
  );
}

export function GroupBoard({layer,
  root,
  tab,
  chooseTab,
  prefs,
  selected,
  edit,
  select,
  change,
  stocks,
  finish,
  stopEditing,
  command,
  openPanel,
  setMenu,
  setStockLeft,
  market,
  enterFocus,
  fold,
  addStock,
  InlineTitle,
}) {
  const counts = useMemo(() => stockCounts(root), [root]);
  const board = useRef();
  const [drag, setDrag] = useState(null);
  const [drop, setDrop] = useState(null);
  const [above, setAbove] = useState(false);
  useLayoutEffect(() => {
    const el = board.current.querySelector(".tv-selected");
    if (!el) return;
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (edit)
      setAbove(el.getBoundingClientRect().bottom > board.current.getBoundingClientRect().bottom - 195);
  }, [selected.id, edit, tab]);
  function activate(n) {
    select(n.id);
    openPanel(null);
  }
  function resetDrag() {
    setDrag(null);
    setDrop(null);
  }
  function destination(n, card = false) {
    const zone = (e) =>
      !card
        ? "inside"
        : e.clientX < e.currentTarget.getBoundingClientRect().left + e.currentTarget.offsetWidth / 2
          ? "before"
          : "after";
    return {
      onDragOver(e) {
        if (!drag || drag === n.id) return;
        e.stopPropagation();
        e.preventDefault();
        setDrop({ id: n.id, zone: zone(e) });
      },
      onDragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget)) setDrop((prev) => (prev?.id === n.id ? null : prev));
      },
      onDrop(e) {
        if (!drag) return;
        e.preventDefault();
        e.stopPropagation();
        const position = zone(e);
        change((tree) => move(tree, drag, n.id, position), drag, drag);
        resetDrag();
      },
    };
  }
  function renderNode(n, card) {
    const active = n.id === selected.id,
      editing = active && edit;
    const target = drop?.id === n.id;
    const stock = !!n.stock_code; const risk = layer(n);
    const isRoot = n === root;
    const canFocus = !stock && n.node_type !== "note";
    const klass = [
      card ? "tv-card" : "tv-heading",
      active ? "tv-selected" : "",
      editing ? "editing" : "",
      target ? "tv-" + drop.zone : "",
    ].join(" ");
    return (
      <div
        className={klass}
        key={n.id}
        data-id={n.id} {...risk.handlers}
        style={{
          position: "relative", background: n.style.background,
          ...risk.style, color: n.style.color,
          fontStyle: n.style.italic ? "italic" : undefined,
        }}
        draggable={!isRoot && !editing}
        onDragStart={(e) => {
          setDrag(n.id);
          e.dataTransfer.setData("text/plain", n.title);
          e.dataTransfer.effectAllowed = "move";
          openPanel(null);
        }}
        onDragEnd={resetDrag}
        {...destination(n, card)}
        onContextMenu={(e) => {
          e.preventDefault();
          activate(n);
          setMenu({
            left: Math.max(0, Math.min(e.clientX, innerWidth - 248)),
            top: Math.max(0, Math.min(e.clientY, innerHeight - 410)),
          });
        }}
        onClick={(e) => {
          e.currentTarget.querySelector("[data-topic-ready]")?.focus({ preventScroll: true });
          activate(n);
          if (stock) {
            const box = board.current.getBoundingClientRect();
            setStockLeft(e.clientX > box.left + box.width / 2);
            openPanel("stock");
          }
        }}
        onDoubleClick={(e) => {
          if (!e.target.closest("button")) canFocus ? enterFocus(n) : command("edit", n);
        }}
      >
        {!card && (
          <button
            className="tv-fold"
            title={n.collapsed ? "展开" : "折叠"}
            disabled={!n.children.length}
            onClick={(e) => {
              e.stopPropagation();
              fold(n);
            }}
          >
            {n.collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
          </button>
        )}
        {n.dynamic && <CalendarDays size={16} />}
        {n.node_type === "note" && <FileText size={15} />}
        {active && (
          <InlineTitle
            node={n}
            stocks={stocks}
            editing={editing}
            startEditing={() => command("edit", n)}
            above={above}
            finish={finish}
            cancel={stopEditing}
          />
        )}
        {!editing && (
          <span className="tv-name" title={n.title} style={{ fontWeight: n.style.bold ? 750 : undefined }}>
            {n.title}
            {stock && prefs.code && <small>{n.stock_code}</small>}
          </span>
        )}
        {!editing && risk.badge}
        {stock && !editing && <NodeQuote node={n} market={market} />}
        {!card && <small className="tv-count">{counts.get(n.id)} 只</small>}
        {!!n.dynamic && <small>{n.day}</small>}
        {(!card || !!n.notes.length || n.linkedCount != null) && (
          <button
            className="tv-note"
            title="查看笔记"
            onClick={(e) => {
              e.stopPropagation();
              activate(n);
              openPanel("notes");
            }}
          >
            <StickyNote size={15} />
            {n.notes.length + (n.linkedCount || 0) || null}
          </button>
        )}
        {!card && (
          <>
            <button
              title="编辑分类名称"
              onClick={(e) => {
                e.stopPropagation();
                command("edit", n);
              }}
            >
              <Pencil size={14} />
            </button>
            <button
              className="tv-add"
              onClick={(e) => {
                e.stopPropagation();
                addStock(n);
              }}
            >
              <Plus size={14} />
              添加股票
            </button>
          </>
        )}
      </div>
    );
  }
  function section(n, depth) {
    const children = n.children;
    const cards = [],
      groups = [];
    for (const child of children) {
      if (
        !child.dynamic &&
        !child.children.length &&
        (child.stock_code || child.node_type === "note" || child.title === "")
      )
        cards.push(child);
      else groups.push(child);
    }
    return (
      <section className={"tv-group tv-depth-" + Math.min(3, depth)} key={n.id}>
        {renderNode(n, false)}
        {!n.collapsed && (
          <>
            {cards.length > 0 && (
              <div className="tv-grid" {...destination(n)}>
                {cards.map((c) => renderNode(c, true))}
              </div>
            )}
            {groups.map((g) => section(g, depth + 1))}
            {!children.length && n === root && (
              <div className="tv-blank">
                <LayoutGrid size={32} />
                <strong>开始整理你的题材</strong>
                <button className="blue" onClick={() => command("child")}>
                  <Plus size={16} />
                  添加一级分类
                </button>
              </div>
            )}
          </>
        )}
      </section>
    );
  }
  const branch = root.children.find((n) => n.id === tab);
  return (
    <>
      <nav className="tv-tabs" aria-label="一级分类">
        <button aria-pressed={!tab} onClick={() => chooseTab(root)}>
          全部
        </button>
        {root.children
          .filter((n) => n.title)
          .map((n) => (
            <button
              key={n.id}
              aria-pressed={tab === n.id}
              {...destination(n)}
              className={drop?.id === n.id ? "tv-inside" : ""}
              onClick={() => chooseTab(n)}
              onDoubleClick={() => n.node_type === "text" && enterFocus(n)}
            >
              {n.dynamic && <CalendarDays size={14} />}
              <span>{n.title}</span>
              <small>{counts.get(n.id)}</small>
            </button>
          ))}
      </nav>
      <div className={"tv-board" + (prefs.large ? " tv-large" : "")} ref={board}>
        {branch ? section(branch, 1) : section(root, 0)}
      </div>
    </>
  );
}
