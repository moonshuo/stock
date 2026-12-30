"use client";
import { addTopics, collectNotes, resolveSource } from "../lib/topicNotes";
import TopicNotebook from "./TopicNotebook";
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import {
  CalendarDays,
  ArrowLeft,
  Network,
  Plus,
  Search,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Trash2,
  Download,
  Upload,
  Undo2,
  Redo2,
  StickyNote,
  Palette,
  Minus,
  Maximize,
  LocateFixed,
  X,
  Check,
  GripVertical,
  FileText,
  Keyboard,
  Copy,
  Scissors,
  ClipboardPaste,
} from "lucide-react";
import { useRiskLayer } from "./RiskLayer";
import { stockPool, createNode, validateTopics, locate, duplicate, move, stockSuggestions, layout } from "../lib/topicTree";
import { topicShortcuts } from "../lib/topicShortcuts";
import { liveLadders, refreshLadder, canvasTree, emptyLevel, project, serialize, enableDaily, dailyParent, startDay, addTemplate, category, associatedCodes, syncLadder, advance } from "../lib/topicSnapshots";
import { DayBar, DayHistory, InitialDay, LadderStats } from "./TopicDays";
import { useTopicQuotes, NodeQuote, StockDays } from "./TopicQuotes";
import { GroupBoard, ViewBar, useViewPrefs } from "./TopicViews";
import { pathTo, withFolds } from "../lib/topicViews";
import useTopicStore from "./useTopicStore";
import "./topics.css";

const colors = ["#4363d5", "#138777", "#c57530", "#9860bc", "#c95f83"];
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const selectedKey = "stock-library.current-topic";
async function fetchLadder(date, codes, signal) {
  const res = await fetch("/api/custom-topics/market", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, codes }),
    signal,
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error);
  return result;
}

function Button({ icon: Icon, label, short, shortcuts, showKeys, ...props }) {
  return (
    <button title={shortcuts ? label + " · " + shortcuts.join(" / ") : label} aria-label={label} {...props}>
      <Icon size={16} />
      {!short && label}
      {showKeys && shortcuts && <kbd>{shortcuts[0]}</kbd>}
    </button>
  );
}

function InlineTitle({ node, stocks, finish, cancel, above, editing, startEditing, caret }) {
  // Keep the same native input through the first IME composition and the edit transition.
  const [draft, setDraft] = useState(null);
  const value = editing ? draft ?? node.title : "";
  const [index, setIndex] = useState(-1);
  const [composing, setComposing] = useState(false);
  const ref = useRef(null);
  const done = useRef(false);
  const changed = editing && value.trim() !== node.title;
  const { exact, results } = useMemo(
    () => stockSuggestions(stocks, changed && !composing && node.node_type !== "note" ? value : ""),
    [stocks, value, changed, composing, node.node_type],
  );
  useLayoutEffect(() => {
    if (!editing) {
      done.current = false;
      setDraft(null);
      setIndex(-1);
      setComposing(false);
    }
    if (!editing || draft === null) {
      ref.current.focus({ preventScroll: true });
      if (editing) {
        if (caret == null) ref.current.select();
        else ref.current.setSelectionRange(caret, caret);
      }
    }
  }, [editing]);
  useLayoutEffect(() => {
    const list = ref.current.parentElement.querySelector(".tm-results");
    const choice = list?.querySelector(".chosen");
    if (choice) list.scrollTop = choice.offsetTop - (list.clientHeight - choice.offsetHeight) / 2;
  }, [index]);

  function submit(stock = results[index] || exact, plain = false) {
    if (done.current) return;
    done.current = true;
    if (!value.trim() || (!changed && !plain)) return cancel();
    finish(value.trim(), stock);
  }

  return (
    <span className={editing ? "tm-inline" : "tm-inline tm-ready"} onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onContextMenu={e => e.stopPropagation()}>
      <span className="tm-measure" aria-hidden="true">{value || "　"}</span>
      <input
        ref={ref}
        size={1}
        aria-label={editing ? "节点名称" : "选中后输入以改名"}
        data-topic-ready={editing ? undefined : ""}
        tabIndex={-1}
        autoComplete="off"
        value={value}
        onChange={e => {
          setDraft(e.target.value);
          setIndex(-1);
          if (!editing) startEditing();
        }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onBlur={() => { if (editing) submit(); }}
        onKeyDown={e => {
          if (!editing) return;
          e.stopPropagation();
          if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            done.current = true;
            cancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) submit(null, true);
            else submit();
          } else if (e.key === "Tab") {
            e.preventDefault();
          } else if (results.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setIndex(Math.min(results.length - 1, Math.max(-1, index + (e.key === "ArrowDown" ? 1 : -1))));
          }
        }}
      />
      {exact && <small className="tm-match">{exact.code === value.trim() ? exact.name : exact.code}</small>}
      {!exact && results.length > 0 && (
        <span className={`tm-results ${above ? "above" : ""}`} onMouseDown={e => e.preventDefault()}>
          {results.map((stock, i) => (
            <button key={stock.code} type="button" className={index === i ? "chosen" : ""}
              onClick={() => submit(stock)}>
              {stock.name}<small>{stock.code}</small>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function Board({layer,
  enterFocus,
  fold,
  setStockLeft,
  market,
  root,
  selected,
  select,
  edit,
  stopEditing,
  stocks,
  finish,
  change,
  command,
  setMenu,
  openPanel,
}) {
  const editCaret = useRef(null);
  const canvas = useRef(),
    pan = useRef();
  const [view, setView] = useState({ x: 0, y: 0, z: 1 }),
    [size, setSize] = useState({ w: 0, h: 0 });
  const [drag, setDrag] = useState(null);
  const [drop, setDrop] = useState(null);
  const [graph, setGraph] = useState(() => layout(root, () => ({ w: 100, h: 48 })));
  useLayoutEffect(() => {
    const el = canvas.current;
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Render the current tree, then measure actual text, notes and stock labels before paint.
  useLayoutEffect(() => { editCaret.current = null; }, [edit]);
  const visible = useMemo(() => layout(root, () => ({ w: 100, h: 48 })).nodes, [root]);
  useLayoutEffect(() => {
    const elements = new Map(
      Array.from(canvas.current.querySelectorAll(".tm-node"), (el) => [el.dataset.id, el]),
    );
    const refresh = () =>
      setGraph(
        layout(root, (n) => {
          const el = elements.get(n.id);
          return { w: el.offsetWidth, h: el.offsetHeight };
        }),
      );
    refresh();
    const observer = new ResizeObserver(refresh);
    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [root]);
  function center(z) {
    setView({ x: (size.w - graph.width * z) / 2, y: (size.h - graph.height * z) / 2, z });
  }
  function fit() {
    center(Math.min(1, Math.max(1, size.w - 100) / graph.width, Math.max(1, size.h - 84) / graph.height));
  }
  function zoom(f, x = size.w / 2, y = size.h / 2) {
    setView((v) => {
      const z = Math.max(Math.min(0.05, v.z), Math.min(4, v.z * f));
      return { x: x + ((v.x - x) * z) / v.z, y: y + ((v.y - y) * z) / v.z, z };
    });
  }

  // Keep the selected node anchored as branches grow. Only the fit button
  // may change the scale to match the bounds of the graph.
  const lastGraph = useRef();
  useLayoutEffect(() => {
    if (!size.w || !size.h) return;
    const old = lastGraph.current;
    lastGraph.current = graph;
    const point = graph.nodes.find(p => p.n.id === selected.id);
    if (!point) return;
    const prior = old?.nodes.find(p => p.n.id === selected.id);
    const el = Array.from(canvas.current.querySelectorAll(".tm-node")).find(el => el.dataset.id === selected.id);
    if (!el) return;
    setView(v => {
      let x = old ? v.x : Math.max(36, (size.w - graph.width) / 2);
      let y = old ? v.y : (size.h - graph.height) / 2;
      if (prior) {
        x += (prior.x - point.x) * v.z;
        y += (prior.y - point.y) * v.z;
      }
      const left = x + point.x * v.z, top = y + point.y * v.z;
      const right = left + el.offsetWidth * v.z, bottom = top + el.offsetHeight * v.z;
      if (left < 20) x += 20 - left;
      else if (right > size.w - 48) x += size.w - 48 - right;
      if (top < 20) y += 20 - top;
      else if (bottom > size.h - 68) y += size.h - 68 - bottom;
      return { x, y, z: v.z };
    });
  }, [graph, size, selected.id]);
  useEffect(() => {
    const el = canvas.current;
    const wheel = (e) => {
      if (e.target.closest(".tm-inline")) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.002), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const positions = new Map(graph.nodes.map((p) => [p.n.id, p]));
  const branches = new Set(root.children);
  function zone(e, n) {
    const r = e.currentTarget.getBoundingClientRect(),
      t = (e.clientY - r.top) / r.height;
    if (drag?.siblings.has(n.id) && e.clientX < r.right) return t < 0.5 ? "before" : "after";
    return n === root || e.clientX >= r.right ? "inside" : t < 0.25 ? "before" : t > 0.75 ? "after" : "inside";
  }
  return (
    <div
      className="tm-board"
      ref={canvas}
      onPointerDown={(e) => {
        if (e.target !== canvas.current) return;
        setMenu(null);
        openPanel(null);
        pan.current = { x: e.clientX - view.x, y: e.clientY - view.y };
        canvas.current.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (pan.current) {
          setView({ ...view, x: e.clientX - pan.current.x, y: e.clientY - pan.current.y });
        }
      }}
      onLostPointerCapture={() => (pan.current = null)}
    >
      <div className="tm-world" style={{ width: graph.width, height: graph.height, transform: `translate(${view.x}px,${view.y}px) scale(${view.z})` }}>
        <svg width={graph.width} height={graph.height}>
          {graph.edges.map((edge) => (
            <path key={edge.id} d={edge.d} stroke={colors[edge.branch % colors.length]} />
          ))}
        </svg>
        {visible.map(({ n, branch }) => {
          const p = positions.get(n.id),
            color = colors[branch % colors.length],
            isRoot = n === root;
          const first = branches.has(n); const risk = layer(n);
          const editing = edit && n.id === selected.id;
          const canDrop = drag && !drag.subtree.has(n.id);
          return (
            <div
              key={n.id}
              data-id={n.id}
              className={[
                "tm-node",
                editing ? "editing" : "",
                n.stock_code ? "tm-stock" : "",
                isRoot ? "root" : first ? "branch" : "",
                n.id === selected.id ? "selected" : "",
                drop?.id === n.id ? drop.zone : "",
              ].join(" ")}
              style={{
                left: p?.x,
                top: p?.y,
                "--branch": color,
                background: n.style.background || (first ? color + "16" : undefined),
                ...risk.style, color: n.style.color,
                fontWeight: n.style.bold ? "bold" : undefined,
                fontStyle: n.style.italic ? "italic" : undefined,
              }}
              draggable={!isRoot && !editing}
              onDragStart={(e) => {
                const subtree = new Set();
                function collect(node) {
                  subtree.add(node.id);
                  node.children.forEach(collect);
                }
                collect(n);
                setDrag({ id: n.id, subtree, siblings: new Set(locate(root, n.id)?.parent?.children.map(c => c.id)) });
                e.dataTransfer.setData("text/plain", n.title);
                e.dataTransfer.effectAllowed = "move";
                openPanel(null);
              }}
              onDragOver={(e) => {
                if (canDrop) {
                  e.preventDefault();
                  setDrop({ id: n.id, zone: zone(e, n) });
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                  setDrop(prev => prev?.id === n.id ? null : prev);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (canDrop) change((tree) => move(tree, drag.id, n.id, zone(e, n)), drag.id, drag.id);
                setDrag(null);
                setDrop(null);
              }}
              onDragEnd={() => {
                setDrag(null);
                setDrop(null);
              }}
              onClick={(e) => {
                e.currentTarget.querySelector("[data-topic-ready]")?.focus({ preventScroll: true });
                select(n.id);
                if (n.stock_code) {
                  const rect = canvas.current.getBoundingClientRect();
                  setStockLeft(e.clientX > rect.left + rect.width / 2);
                }
                openPanel(n.stock_code ? "stock" : null);
              }}
              onDoubleClick={e => {
                if (e.target.closest("button")) return;
                if (e.target.matches(".tm-title")) {
                  e.preventDefault();
                  // Hit-test before the title is replaced by the single-line editor.
                  const pos = document.caretPositionFromPoint?.(e.clientX, e.clientY);
                  const range = !pos && document.caretRangeFromPoint?.(e.clientX, e.clientY);
                  const text = pos?.offsetNode ?? range?.startContainer;
                  editCaret.current = text === e.target.firstChild
                    ? pos?.offset ?? range.startOffset
                    : n.title.length;
                  command("edit", n);
                } else if (n.node_type === "text") enterFocus(n);
                else command("edit", n);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                select(n.id);
                openPanel(null);
                setMenu({
                  left: Math.min(e.clientX, innerWidth - 248),
                  top: Math.max(0, Math.min(e.clientY, innerHeight - 410)),
                });
              }}
            >
              {n.id === selected.id && (
                <InlineTitle caret={editCaret.current} editing={editing} startEditing={() => command("edit", n)}
                  node={n} stocks={stocks} finish={finish} cancel={stopEditing}
                  above={view.y + (p?.y || 0) * view.z > size.h / 2} />
              )}
              {!editing && (
                <span>
                  {n.node_type === "note" && <FileText size={14} />} <span className="tm-title">{n.title}</span>
                  {n.stock_code && <small>{n.stock_code}</small>}
                </span>
              )}
              {!editing && risk.badge}
              {!editing && n.stock_code && <NodeQuote node={n} market={market}/>}
              {canDrop && (
                <span className="tm-child-zone" aria-hidden="true">
                  {drop?.id === n.id && <span>{{inside:"设为子节点", before:"移到上方", after:"移到下方"}[drop.zone]}</span>}
                </span>
              )}
              {n.dynamic && (
                <button className="tm-calendar" title={"动态节点 · " + n.day} onClick={e => {
                  e.stopPropagation();
                  select(n.id);
                  openPanel(null);
                }}><CalendarDays size={16}/></button>
              )}
              {(!!n.notes.length || n.linkedCount != null) && (
                <button
                  title={"查看笔记 · " + n.title}
                  onClick={(e) => {
                    e.stopPropagation();
                    select(n.id);
                    openPanel("notes");
                  }}
                >
                  <StickyNote size={16} />{n.linkedCount != null && (n.notes.length + n.linkedCount)}
                </button>
              )}
              {!!n.children.length && (
                <button
                  className="tm-fold"
                  title={n.collapsed ? "展开" : "折叠"}
                  onClick={(e) => {
                    e.stopPropagation();
                    fold(n);
                  }}
                >
                  {n.collapsed ? "+" : "−"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="tm-zoom">
        <Button
          short
          label="缩小"
          icon={Minus}
          onClick={() => zoom(0.85)}
        />
        <button
          onClick={() => center(1)}
        >
          {Math.round(view.z * 100)}%
        </button>
        <Button
          short
          label="放大"
          icon={Plus}
          onClick={() => zoom(1.18)}
        />
        <i />
        <Button short label="居中" icon={LocateFixed} onClick={() => center(view.z)} />
        <Button
          short
          label="适应画布"
          icon={Maximize}
          onClick={() => fit()}
        />
      </div>
    </div>
  );
}

export default function TopicLibrary({ universe, stocks, onExit }) {
  const { topics, status, update, flush } = useTopicStore();
  const {controls,layer} = useRiskLayer(topics);
  const [shortcuts] = useState(() => topicShortcuts(globalThis.navigator));
  const { labels } = shortcuts;
  const [current, setCurrent] = useState(() =>
      typeof window === "undefined" ? null : localStorage.getItem(selectedKey),
    ),
    [id, setId] = useState(null);
  const [search, setSearch] = useState(""),
    [hidden, setHidden] = useState(() => typeof window !== "undefined" && innerWidth < 750);
  const [panel, openPanel] = useState(null),
    [menu, setMenu] = useState(null),
    [edit, setEdit] = useState(false);
  const [stockLeft, setStockLeft] = useState(false);
  const [clip, setClip] = useState(null);
  // A new note stays outside the saved tree until its title is accepted.
  const [draftNode, setDraftNode] = useState(null);
  const past = useRef([]).current,
    future = useRef([]).current,
    file = useRef(),
    dragTopic = useRef();
  const stockList = useMemo(
    () => Array.from(new Map([...universe, ...stocks].map((s) => [s.code, s])).values()),
    [universe, stocks],
  );
  const [dates, setDates] = useState({});
  const [calendar, setCalendar] = useState(null);
  const [calendarError, setCalendarError] = useState("");
  const [showStats, setShowStats] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef();
  const [autoError, setAutoError] = useState("");
  const lastRefresh = useRef();
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => fetch("/api/custom-topics/market", { signal: controller.signal, cache: "no-cache" })
      .then(r => r.json()).then(data => {
        if (data.error) throw Error(data.error);
        setCalendarError("");
        setCalendar(data);
      }).catch(error => { if (!controller.signal.aborted) setCalendarError(error.message); });
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, []);
  const stored = topics?.find((t) => t.id === current) || topics?.[0];
  const root = useMemo(() => stored && project(stored, dates, calendar?.latest), [stored, dates, calendar?.latest]);
  const [revealId, setRevealId] = useState(null);
  const { prefs, local, patch } = useViewPrefs(stored?.id);
  const trail = useMemo(() => pathTo(root, local.focus), [root, local.focus]);
  const focused = trail.length > 0;
  const mode = focused ? "map" : prefs.mode;
  const foldKey = focused ? "focusFolds" : mode;
  const folds = local[foldKey];
  const tab = mode === "board" && root?.children.find(n => n.id === local.tab)?.id;
  const fallbackId = trail.at(-1)?.id || tab || root?.id;
  // A restored topic or undo entry can point outside the current branch.
  const selectionPath = pathTo(root, id);
  const visiblePath = selectionPath.slice(selectionPath.findIndex(n => n.id === fallbackId));
  const visibleSelection = visiblePath[0]?.id === fallbackId
    ? visiblePath.find(n => folds?.[n.id] ?? n.collapsed) || visiblePath.at(-1)
    : null;
  const target = root && locate(root, visibleSelection?.id || fallbackId);
  // Removing the last stock selects its group, which may now be hidden.
  const hiddenLevel = target?.parent?.dynamic?.template === "ladder" &&
    target.parent.id !== revealId && emptyLevel(target.node);
  const { node: selected, parent } = hiddenLevel
    ? locate(root, target.parent.id)
    : target || { node: root };
  const owner = root && dailyParent(root, selected.id);
  const ladder = owner?.dynamic.template === "ladder";
  const previous = owner && calendar?.days[calendar.days.indexOf(owner.day) - 1];
  useLayoutEffect(() => {
    live.current = { topics, root, selected };
    return () => { live.current = null; };
  }, [topics, root, selected]);
  // The calendar refresh is also the one-minute market heartbeat. Fetch once
  // for all live ladders in this topic, without changing selection or undo.
  useEffect(() => {
    if (!calendar || !root || busy || edit || (panel === "notes" || panel === "pick" || panel === "pool")) return;
    if (lastRefresh.current?.stored === stored && lastRefresh.current.calendar === calendar) return;
    const ids = liveLadders(root, calendar.latest);
    setAutoError("");
    if (!ids.length) return;
    const codes = associatedCodes(root, { day: calendar.latest });
    if (!codes.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (document.hidden) return;
      try {
        const result = await fetchLadder(calendar.latest, codes, controller.signal);
        if (controller.signal.aborted || live.current?.topics !== topics || live.current.root !== root) return;
        const tree = project(stored, dates, calendar.latest);
        let changed = false;
        for (const key of ids) {
          const branch = locate(tree, key)?.node;
          if (branch && refreshLadder(branch, result)) changed = true;
        }
        if (result.unavailable.length) setAutoError(result.unavailable.length + " 只股票缺少行情，保留原状");
        if (!changed) return;
        tree.updated_at = new Date().toISOString();
        const saved = serialize(tree, stored, calendar.latest);
        lastRefresh.current = { stored: saved, calendar };
        update(topics.map(t => t === stored ? saved : t));
      } catch (error) {
        if (!controller.signal.aborted) setAutoError("梯队自动更新失败 · " + error.message);
      }
    }, 900);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [calendar, root, stored, topics, dates, busy, edit, panel]);
  const displayedRoot = useMemo(() => {
    if (!draftNode || !selected) return root && canvasTree(root, revealId);
    const copy = project(stored, dates, calendar?.latest);
    const dest = locate(copy, selected.id).node;
    dest.collapsed = false;
    dest.children.push(draftNode);
    return canvasTree(copy, revealId);
  }, [stored, dates, calendar, root, selected, draftNode, revealId]);
  const viewTree = useMemo(() => {
    if (!displayedRoot) return null;
    const visible = { ...folds };
    for (const n of trail.slice(0, -1)) visible[n.id] = false;
    if (draftNode) visible[selected.id] = false;
    const tree = withFolds(displayedRoot, visible);
    const sources = topics.filter(t => t.id !== tree.id);
    for (const child of tree.children) {
      if (child.stock_code) continue;
      const source = resolveSource(child, sources);
      if (source) child.linkedCount = collectNotes(source, child.day || tree.day || today()).length;
    }
    return tree;
  }, [displayedRoot, folds, trail, draftNode, selected, topics]);
  const viewRoot = (focused && locate(viewTree, local.focus)?.node) || viewTree;
  const market = useTopicQuotes(viewTree, calendar);
  const quoteDay = market.byId.get(selected?.id);
  function stopEditing() {
    setEdit(false);
    setDraftNode(null);
  }
  const stock = selected?.stock_code && stockList.find((s) => s.code === selected.stock_code);
  function select(next) {
    setId(next);
    setMenu(null);
    stopEditing();
  }
  function applyFolds(next, node) {
    patch({ [foldKey]: next });
    select(node.id);
    openPanel(null);
  }
  function fold(node) {
    applyFolds({ ...folds, [node.id]: !node.collapsed }, node);
  }
  function chooseTab(node) {
    patch({ tab: node.id === root.id ? null : node.id, board: { ...local.board, [root.id]: false, [node.id]: false } });
    select(node.id);
    openPanel(null);
  }
  function switchMode(next) {
    const path = pathTo(root, selected.id);
    const changes = { focus: null };
    if (next === "board" && local.tab && !path.some(n => n.id === local.tab)) changes.tab = null;
    patch(changes, { mode: next });
    const firstClosed = path.find(n => local[next]?.[n.id] ?? n.collapsed);
    select(firstClosed?.id || selected.id);
    openPanel(null);
  }
  function enterFocus(node) {
    patch({ focus: node.id, focusFolds: { ...local.focusFolds, [node.id]: false } });
    select(node.id);
    openPanel(null);
  }
  function exitFocus(toRoot = false) {
    const path = toRoot ? [root] : trail;
    const changes = { focus: null };
    if (local.tab && !path.some(n => n.id === local.tab)) changes.tab = null;
    patch(changes);
    const firstClosed = path.find(n => local[prefs.mode]?.[n.id] ?? n.collapsed);
    select(firstClosed?.id || path.at(-1).id);
    openPanel(null);
  }
  function addStock(node) {
    select(node.id);
    openPanel(null);
    setDraftNode(createNode(""));
    setEdit(true);
  }
  function switchTo(next) {
    setRevealId(null);
    setCurrent(next);
    localStorage.setItem(selectedKey, next || "");
    select(next);
    openPanel(null);
    flush();
  }
  function snapshot() {
    return { topics, current: root?.id, id: selected?.id, dates };
  }
  function commit(next) {
    past.push(snapshot());
    if (past.length > 100) past.shift();
    future.length = 0;
    update(next);
  }
  function history(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    const s = from.pop();
    switchTo(s.current);
    setDates(s.dates);
    select(s.id);
    update(s.topics);
    setSearch("");
  }
  function change(fn, nextId = selected.id, targetId = selected.id) {
    // Project fresh editable nodes, sharing only untouched history across undo entries.
    const tree = project(stored, dates, calendar?.latest);
    const { node, parent } = locate(tree, targetId);
    if (fn(tree, node, parent) === false) return;
    node.updated_at = tree.updated_at = new Date().toISOString();
    const path = pathTo(tree, nextId);
    const changes = {};
    if (tab && path[1]?.id !== tab) changes.tab = null;
    if (focused && !path.some(n => n.id === local.focus)) changes.focus = null;
    const expanded = path.slice(0, -1).filter(n => folds?.[n.id] ?? n.collapsed);
    if (expanded.length) changes[foldKey] = { ...folds, ...Object.fromEntries(expanded.map(n => [n.id, false])) };
    if (Object.keys(changes).length) patch(changes);
    const saved = serialize(tree, stored, calendar?.latest);
    commit(topics.map((t) => (t === stored ? saved : t)));
    setRevealId(null);
    select(nextId);
  }
  function go(day) {
    if (!calendar.days.includes(day)) return alert("该日期休市或超出日历范围，请选择交易日");
    flush();
    setRevealId(null);
    if (focused && trail.slice(0, -1).some(n => n.id === owner.id)) patch({ focus: owner.id });
    setDates(prev => ({ ...prev, [owner.id]: day }));
    select(owner.id);
    openPanel(null);
  }
  function configure(day, template) {
    change((tree, n) => enableDaily(n, day, template));
    setDates(prev => ({ ...prev, [selected.id]: day }));
    openPanel(null);
  }
  function dayAction(action) {
    if (action === "toggleEmpty") {
      setRevealId(revealId === owner.id ? null : owner.id);
      select(owner.id);
      openPanel(null);
      return;
    }
    const snap = owner.dynamic.snapshots[owner.day];
    if (action === "template" && !ladder &&
        !confirm("将此动态节点设为涨停梯队，并补齐当前日期的分类。其他日期内容保留，之后继承股票将进入待确认。继续吗？")) return;
    if (["blank", "inherit"].includes(action) && snap &&
        !confirm("将替换 " + owner.day + " 的现有快照，继续吗？")) return;
    let level;
    if (action === "level") {
      const input = prompt("请输入板数", "6");
      if (input === null) return;
      level = Number(input);
      if (!Number.isSafeInteger(level) || level < 1) return alert("请输入正整数");
    }
    change((tree, n) => {
      if (action === "archive") {
        const snap = n.dynamic.snapshots[n.day];
        const now = new Date().toISOString();
        n.dynamic.snapshots[n.day] = { ...snap, archived_at: now, updated_at: now };
      }
      else if (action === "level") category(n, level);
      else if (action === "template") {
        n.dynamic.template = "ladder";
        addTemplate(n);
      }
      else startDay(n, previous, action, dates, calendar.latest);
      n.collapsed = false;
    }, owner.id, owner.id);
    if (action === "level" || action === "template") setRevealId(owner.id);
    openPanel(null);
  }
  async function sync() {
    const codes = associatedCodes(root, owner);
    if (!codes.length) return alert("请先在题材中关联股票");
    setBusy(true);
    try {
      const result = await fetchLadder(owner.day, codes);
      if (!live.current) return;
      if (live.current.topics !== topics || live.current.root !== root || live.current.selected !== selected)
        throw Error("同步期间页面或题材发生变化，请重新同步");
      change((tree, n) => {
        if (!n.dynamic.snapshots[n.day]) addTemplate(n);
        syncLadder(n, result);
        n.collapsed = false;
      }, owner.id, owner.id);
      openPanel(null);
      const openCount = result.rows.filter((r) => r.count === "open").length;
      const sealedCount = result.rows.length - openCount;
      alert("已匹配 " + sealedCount + " 只涨停股" + (openCount ? "、" + openCount + " 只炸板股" : "") + "，保留人工调整。" +
        (result.confirmed ? "行情已收盘确认。" : "盘中结果暂定。") +
        (result.unavailable.length ? result.unavailable.length + " 只未取得有效行情，保留原状。" : ""));
    } catch (error) {
      alert("未同步：" + error.message);
    } finally {
      setBusy(false);
    }
  }
  function promote(target) {
    change(tree => advance(locate(tree, owner.id).node, selected.id, target));
    openPanel(null);
  }
  function create() {
    const name = prompt("新建题材")?.trim();
    if (!name) return;
    const t = createNode(name);
    commit([...topics, t]);
    setSearch("");
    switchTo(t.id);
  }
  function rename(t) {
    const name = prompt("重命名题材", t.title)?.trim();
    if (!name) return;
    const renamed = { ...t, title: name, updated_at: new Date().toISOString() };
    if (t.stock_code && name !== t.title) {
      if (!confirm("重命名将解除根节点的股票关联，继续吗？")) return;
      renamed.stock_code = null;
      renamed.node_type = "text";
    }
    commit(topics.map((x) => (x !== t ? x : renamed)));
    setSearch("");
  }
  function remove(t) {
    if (!confirm("确定删除「" + t.title + "」及全部节点和笔记？")) return;
    const next = topics.filter((x) => x !== t);
    commit(next);
    if (stored === t) switchTo(next[0]?.id);
  }
  function insert(child, sibling = false) {
    change((tree, n, p) => {
      const dest = sibling ? p : n;
      dest.collapsed = false;
      dest.children.splice(sibling ? dest.children.indexOf(n) + 1 : dest.children.length, 0, child);
      dest.updated_at = new Date().toISOString();
    }, child.id);
  }
  function finish(title, stock) {
    if (draftNode) return insert(stock ? createNode(stock.name, "stock", stock.code) : { ...draftNode, title });
    change((tree, n) => {
      n.title = stock?.name || title;
      n.stock_code = stock?.code || null;
      if (n.node_type !== "note") n.node_type = stock ? "stock" : "text";
    });
  }
  function command(key, n = selected) {
    setMenu(null);
    openPanel(null);
    if (key === "undo") return history(past, future);
    if (key === "redo") return history(future, past);
    if (!n) return;
    if (key === "dynamic") {
      if (!calendar) return alert(calendarError || "交易日历加载中");
      return openPanel(n.dynamic ? "history" : "dynamic");
    }
    if (key === "child") return insert(createNode("子节点"));
    if (key === "sibling") {
      if (!parent) return;
      return insert(createNode("同级节点"), true);
    }
    if (key === "edit" || key === "note") {
      if (key === "note") setDraftNode(createNode("", "note"));
      else setId(n.id);
      setEdit(true);
      return;
    }
    if (key === "copy" || key === "cut") setClip(serialize(n));
    if (key === "paste" && clip) insert(project(duplicate(clip), dates, calendar?.latest));
    if ((key === "delete" || key === "cut") && parent)
      change((tree, node, p) => {
        p.children.splice(p.children.indexOf(node), 1);
        p.updated_at = new Date().toISOString();
      }, parent.id);
    if (["notes", "style", "keys"].includes(key)) openPanel(key);
  }
  useEffect(() => {
    function keydown(e) {
      if ((panel === "notes" || panel === "pick" || panel === "pool")) return;
      const key = shortcuts.resolve(e);
      if (!key) return;
      if (edit) {
        if (key === "cancel") stopEditing();
        return;
      }
      if (key === "cancel") {
        if (focused && !menu && !e.target.closest?.("textarea,select,input:not([data-topic-ready])")) {
          exitFocus();
          return;
        }
        setMenu(null);
        openPanel(null);
        if (!e.target.matches?.("[data-topic-ready]")) e.target.blur?.();
        return;
      }
      if (e.target.closest?.("input:not([data-topic-ready]),textarea,select,[contenteditable]")) return;
      if ((e.ctrlKey || e.metaKey) && window.getSelection()?.toString()) return;
      if (e.repeat && ["child", "sibling", "delete", "cut", "paste"].includes(key)) {
        e.preventDefault();
        return;
      }
      if (root || key === "undo" || key === "redo") {
        e.preventDefault();
        command(key);
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  async function importFile(e) {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const data = validateTopics(JSON.parse(await f.text()), calendar && new Set(calendar.days));
      const added = data.topics.map(duplicate);
      if (added.length) {
        commit([...topics, ...added]);
        setSearch("");
        switchTo(added[0].id);
      }
    } catch (error) {
      alert("导入失败：" + error.message);
    }
  }
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, topics }, null, 2)], { type: "application/json" }),
    );
    a.download = "自定义题材库-" + today() + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const actions = [
    ["child", "子节点", Plus],
    ["sibling", "同级", Plus, !parent],
    ["edit", "编辑节点", Pencil],
    ["notes", "笔记", StickyNote],
    ["style", "样式", Palette],
    ["undo", "撤销", Undo2, !past.length],
    ["redo", "重做", Redo2, !future.length],
    ["delete", "删除", Trash2, !parent],
    ["note", "笔记子节点", FileText],
    ["copy", "复制", Copy],
    ["cut", "剪切", Scissors, !parent],
    ["paste", "粘贴", ClipboardPaste, !clip],
    ["dynamic", selected?.dynamic ? "历史记录" : "设为动态节点", CalendarDays],
  ];
  function buttons(list, showKeys = false) {
    return list.map(([key, label, icon, disabled]) => (
      <Button
        key={key}
        label={label}
        shortcuts={labels[key]}
        showKeys={showKeys}
        icon={icon}
        className={key === "child" ? "blue" : ""}
        disabled={disabled || (!root && key !== "undo" && key !== "redo")}
        onClick={() => command(key)}
      />
    ));
  }
  function notes(next) {
    change((tree, n) => {
      n.notes = next;
    });
  }
  function style(patch) {
    change((tree, n) => {
      n.style = patch ? { ...n.style, ...patch } : {};
    });
  }
  return (
    <main
      className="tm"
      onPointerDown={(e) => {
        if (!e.target.closest(".tm-menu")) setMenu(null);
      }}
    >
      <header className="tm-line">
        <Button
          icon={ArrowLeft}
          label="返回分类库"
          onClick={() => {
            flush();
            onExit();
          }}
        />
        <i />
        <Network size={20} />
        <strong>自定义题材库</strong>
        {controls}
        <button className="tm-status" title="立即保存" onClick={flush}>
          {status === "已保存" && <Check size={15} />}
          {status}
        </button>
        <input hidden type="file" accept=".json" ref={file} onChange={importFile} />
        <Button label="导入" icon={Upload} disabled={!topics} onClick={() => file.current.click()} />
        <Button label="导出" icon={Download} disabled={!topics} onClick={download} />
      </header>
      {topics && (
        <div className="tm-shell">
          {!hidden && (
            <aside className="tm-list">
              <div className="tm-line">
                <Network size={19} />
                <strong>题材库</strong>
                <small>{topics.length}</small>
                <Button short label="收起题材库" icon={PanelLeftClose} onClick={() => setHidden(true)} />
              </div>
              <Button label="新建题材" icon={Plus} onClick={create} />
              <label>
                <Search size={15} />
                <input
                  type="search"
                  placeholder="搜索题材"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="tm-scroll">
                {topics.map(
                  (t, i) =>
                    t.title.toLowerCase().includes(search.trim().toLowerCase()) && (
                      <div
                        key={t.id}
                        className={"tm-topic " + (t === stored ? "chosen" : "")}
                        draggable
                        onDragStart={(e) => {
                          dragTopic.current = i;
                          e.dataTransfer.setData("text/plain", t.title);
                        }}
                        onDragEnd={() => (dragTopic.current = null)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragTopic.current;
                          if (from == null || from === i) return;
                          const next = [...topics];
                          next.splice(i, 0, ...next.splice(from, 1));
                          commit(next);
                        }}
                      >
                        <button
                          onClick={() => {
                            switchTo(t.id);
                            if (innerWidth < 750) setHidden(true);
                          }}
                          title={t.title}
                        >
                          <GripVertical size={13} />
                          <b style={{ background: colors[i % colors.length] }} />
                          <span>{t.title}</span>
                        </button>
                        <Button short label="重命名" icon={Pencil} onClick={() => rename(t)} />
                        <Button short label="删除题材" icon={Trash2} onClick={() => remove(t)} />
                      </div>
                    ),
                )}
                {search &&
                  !topics.some((t) => t.title.toLowerCase().includes(search.trim().toLowerCase())) && (
                    <p>没有匹配的题材</p>
                  )}
              </div>
            </aside>
          )}
          <section className="tm-work">
            {root && <ViewBar {...{prefs, patch, trail, enterFocus, exitFocus, selected, folds, applyFolds, switchMode}} tree={viewRoot}/>}
            <div className="tm-toolbar tm-line">
              {hidden && (
                <Button label="展开题材库" icon={PanelLeftOpen} short onClick={() => setHidden(false)} />
              )}
              {root && root.dynamic?.template !== "ladder" && (
                <Button label="从题材库选取" icon={Plus} disabled={busy || !!edit || !!(root.dynamic && !root.day)}
                  onClick={() => openPanel("pick")} />
              )}
              {root && <Button label="股票池" icon={Plus} disabled={busy || !!edit} onClick={() => openPanel("pool")} />}
              {parent && [-1,1].map(step => {
                const sibling = parent.children[parent.children.indexOf(selected) + step];
                return <button key={step} disabled={busy || !!edit || !sibling}
                  onClick={() => change(tree => move(tree, selected.id, sibling.id, step < 0 ? "before" : "after"))}>
                  {step < 0 ? "↑ 上移" : "↓ 下移"}
                </button>;
              })}
              {buttons(actions.slice(0, 5))}
              <i />
              {buttons(actions.slice(5, 8))}
              {!selected?.dynamic && buttons(actions.slice(-1))}
              <Button short label="快捷键" icon={Keyboard} onClick={() => openPanel("keys")} />
            </div>
            {autoError && <small role="status">{autoError}</small>}
            {calendarError && <small role="alert">交易日历加载失败，暂不能切换日期 · {calendarError}</small>}
            {root && mode === "board" ? (
              <GroupBoard layer={layer} key={root.id} root={viewTree} selected={draftNode || selected} stocks={stockList}
                {...{tab, chooseTab, prefs, select, edit, stopEditing, finish, change, command, setMenu, openPanel,
                  market, setStockLeft, enterFocus, fold, addStock, InlineTitle}}/>
            ) : root ? (
              <Board layer={layer}
                key={viewRoot.id}
                enterFocus={enterFocus}
                fold={fold}
                market={market}
                setStockLeft={setStockLeft}
                root={viewRoot}
                selected={draftNode || selected}
                {...{ select, edit, stopEditing, finish, change, command, setMenu, openPanel }}
                stocks={stockList}
              />
            ) : (
              <div className="tm-board tm-empty">
                <Network size={44} />
                <strong>创建你的第一张题材导图</strong>
                <span>从一个题材开始，逐步添加分支、股票和复盘笔记</span>
                <Button className="blue" icon={Plus} label="新建题材" onClick={create} />
              </div>
            )}
            {root && (
              <footer className="tm-line">
                <StickyNote size={16} />
                <strong>{selected.title}</strong>
                <button onClick={() => openPanel("notes")}>复盘笔记 · {selected.notes.length + (viewTree.children.find(n => n.id === selected.id)?.linkedCount || 0)}</button>
                {ladder && <button className={showStats ? "chosen" : ""} onClick={() => {
                  openPanel(null);
                  setShowStats(!showStats);
                }}>梯队统计</button>}
                {owner && calendar ? (
                  <DayBar {...{ owner, calendar, go, busy, sync }}
                    showingEmpty={owner.id === revealId} action={dayAction} history={() => openPanel("history")}/>
                ) : <small>{labels.child[0]} 添加子节点　 选中打字改名　 {labels.sibling[0]} 添加同级　 {labels.undo[0]} 撤销</small>}
              </footer>
            )}
            {ladder && showStats && calendar && <LadderStats owner={owner} days={calendar.days}/>}
            {menu && (
              <div className="tm-menu" style={menu}>
                {ladder && selected.stock_code && selected !== owner && <>
                  <button onClick={() => promote(typeof parent.level === "number" ? parent.level + 1 :
                    (selected.previousLevel || 0) + 1)}>晋级</button>
                  <button onClick={() => promote("broken")}>断板</button>
                  <button onClick={() => promote("open")}>炸板</button>
                  <button onClick={() => command("delete")}>移出梯队</button>
                </>}
                {buttons(actions.slice(-1), true)}
                {buttons(actions.slice(0, -1), true)}
              </div>
            )}
            {panel === "notes" && selected && (
              <TopicNotebook key={`notebook:${selected.id}:${owner?.day || ""}`} node={selected} day={owner?.day || today()}
                topics={topics.filter(t => t.id !== root.id)} root={root} status={status} save={notes}
                link={value => change((tree, n) => { n.noteTopicId = value; })}
                close={() => { flush(); openPanel(null); }}
                copy={note => { insert(createNode(note.date + "\n" + note.text, "note")); openPanel(null); }} />
            )}
            {panel === "pool" && root && <StockPool root={root} stocks={stockList} initial={selected.stock_code ? parent?.id : selected.id}
              close={() => openPanel(null)} add={(id, stock) => {
                const child = createNode(stock.name, "stock", stock.code);
                change((_, dest) => {
                  if (dest.children.some(c => c.stock_code === stock.code)) return false;
                  dest.children.push(child);
                }, child.id, id);
              }}/>}
            {panel === "pick" && root && <TopicPicker root={root} sources={topics.filter(t => t.id !== root.id)}
              close={() => openPanel(null)} apply={ids => {
                const tree = project(stored, dates, calendar?.latest);
                const added = addTopics(tree, topics.filter(t => t.id !== root.id), ids);
                if (!added.length) return;
                change((_, node) => { node.children = tree.children; }, added[0].id, root.id);
                openPanel(null);
              }}/>}
            {panel && panel !== "notes" && panel !== "pick" && panel !== "pool" && (
              <aside className={panel === "stock" ? `tm-drawer tm-stock-drawer ${stockLeft ? "left" : ""}` : "tm-drawer"}>
                <div className="tm-line">
                  <strong>
                    {{ dynamic: "设为动态节点", history: "历史记录", notes: "复盘笔记", style: "节点样式", stock: "个股行情", keys: "操作指南" }[panel]}
                  </strong>
                  <Button label="关闭" short icon={X} onClick={() => openPanel(null)} />
                </div>
                {panel === "keys" ? (
                  <>
                    <div className="tm-key-system">{shortcuts.system} 快捷键</div>
                    <dl className="tm-keys">
                      {Object.entries(labels).map(([key, combos]) => (
                        <div key={key}>
                          <dt>{{ child: "新增子节点", sibling: "新增同级节点", edit: "编辑节点", delete: "删除子树",
                            cancel: "退出编辑", undo: "撤销", redo: "重做", copy: "复制", cut: "剪切", paste: "粘贴" }[key]}</dt>
                          <dd>{combos.map(combo => <kbd key={combo}>{combo}</kbd>)}</dd>
                        </div>
                      ))}
                    </dl>
                    <p>按 {labels.child[0]} 新增子节点，按 {labels.sibling[0]} 新增同级节点。选中后直接打字替换名称，双击文字在点击处编辑，双击分类留白进入专注模式，按 {labels.sibling[0]} 或点击空白处保存。</p>
                    <p>完整股票名或六位代码会自动关联。用 ↑ ↓ 选择候选，按 Shift + {labels.sibling[0]} 保留普通文本。</p>
                    <p>选中节点，点击「设为动态节点」选择初始交易日。用日历切换快照，普通分支不随日期改变。涨停梯队按分类板数统计，改名不会改变分类的板数。</p>
                    <p>关联股票后，本题材长期记住它。打开题材时，最近交易日的梯队每分钟自动更新。断板后自动移出，再次涨停时重新上榜。手动调整和已归档快照保留。</p>
                    <p>拖到节点中央可归入子级，拖到上缘或下缘可调整顺序。拖动画布平移，滚轮缩放。</p>
                  </>
                ) : (
                  selected && (
                    <>
                      <h3>
                        {selected.title} {selected.stock_code}
                      </h3>
                      {panel === "dynamic" && !selected.dynamic && calendar &&
                        <InitialDay key={selected.id} calendar={calendar} save={configure}/>}
                      {panel === "history" && owner && calendar && <DayHistory owner={owner} go={go}/>}
                      {panel === "stock" && (
                        <>
                          {quoteDay && <StockDays key={selected.stock_code + quoteDay} day={quoteDay}
                            code={selected.stock_code} quote={market.quotes[quoteDay]?.[selected.stock_code]}/>}
                          <h4>股票分类</h4>
                          {stock?.classifications?.map((c, i) => (
                            <article key={i}>
                              <b>
                                {c.primary_sector} › {c.secondary_sector}
                              </b>
                              <p>{c.tertiary_sectors?.join(" · ")}</p>
                            </article>
                          ))}
                          {!stock?.classifications?.length && <p>暂无产业分类</p>}
                          <p>{stock?.reason}</p>
                          <Button label="笔记" icon={StickyNote} onClick={() => openPanel("notes")} />
                        </>
                      )}
                      {panel === "style" && (
                        <>
                          {[
                            ["background", "背景颜色"],
                            ["color", "文字颜色"],
                          ].map(([k, label]) => (
                            <label key={k}>
                              {label}
                              <input
                                type="color"
                                value={selected.style[k] || (k === "background" ? "#ffffff" : "#19263d")}
                                onChange={(e) => style({ [k]: e.target.value })}
                              />
                            </label>
                          ))}
                          <div className="tm-line">
                            <button
                              className={selected.style.bold ? "chosen" : ""}
                              onClick={() => style({ bold: !selected.style.bold })}
                            >
                              加粗
                            </button>
                            <button
                              className={selected.style.italic ? "chosen" : ""}
                              onClick={() => style({ italic: !selected.style.italic })}
                            >
                              斜体
                            </button>
                            <button onClick={() => style(null)}>恢复默认</button>
                          </div>
                        </>
                      )}
                    </>
                  )
                )}
              </aside>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function TopicPicker({ root, sources, close, apply }) {
  const dialog = useRef(null);
  const [query, search] = useState("");
  const [ids, choose] = useState([]);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  const rows = sources.filter(t => t.title.toLowerCase().includes(query.trim().toLowerCase()));
  return <dialog ref={dialog} className="tn-picker" aria-label="从题材库选取" onCancel={close}>
    <div className="tn-head"><strong>从题材库选取</strong><button aria-label="关闭" onClick={close}><X size={18}/></button></div>
    <p>添加到 {root.title}　{root.day}</p>
    <input type="search" aria-label="搜索题材" placeholder="搜索题材，可多选" value={query} onChange={e => search(e.target.value)}/>
    <section>
      {!rows.length && <p>没有可选题材</p>}
      {rows.map(t => {
        const existing = root.children.find(n => !n.stock_code && resolveSource(n, sources)?.id === t.id);
        const bound = existing?.noteTopicId === t.id;
        const count = collectNotes(t, root.day || today()).length;
        return <label key={t.id}>
          <input type="checkbox" checked={bound || ids.includes(t.id)} disabled={bound}
            onChange={e => choose(e.target.checked ? [...ids,t.id] : ids.filter(id => id !== t.id))}/>
          <strong>{t.title}</strong>
          <small>{bound ? "已关联" : existing ? "关联已有节点" : ""}　{count} 篇笔记</small>
        </label>;
      })}
    </section>
    <button className="blue" disabled={!ids.length} onClick={() => apply(ids)}>确认选取（{ids.length}）</button>
  </dialog>;
}

function StockPool({ root, stocks, initial, close, add }) {
  const dialog = useRef(null);
  const [query, search] = useState("");
  const [target, choose] = useState(initial);
  const pool = stockPool(root);
  const dest = pool.groups.find(g => g.node.id === target)?.node || pool.groups[0]?.node;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="tn-picker" aria-label="股票池" onCancel={close}>
    <div className="tn-head"><strong>{root.title} · 股票池（{pool.stocks.size}）</strong>
      <button aria-label="关闭" onClick={close}><X size={18}/></button></div>
    {dest ? <>
      <label>添加到<select style={{maxWidth:"78%"}} value={dest.id} onChange={e => choose(e.target.value)}>
        {pool.groups.map(g => <option key={g.node.id} value={g.node.id}>{g.path}</option>)}
      </select></label>
      <input type="search" aria-label="搜索股票" placeholder="输入股票名称或代码" value={query} onChange={e => search(e.target.value)}/>
      {stockSuggestions(stocks,query).results.map(s => {
        const exists = dest.children.some(c => c.stock_code === s.code);
        return <button key={s.code} disabled={exists} onClick={() => { add(dest.id,s); search(""); }}>
          {s.name}　{s.code}　{exists ? "已添加" : "＋ 添加"}
        </button>;
      })}
    </> : <p>当前题材没有可手动添加的分组</p>}
    <section>
      {!pool.stocks.size && <p>当前题材暂无股票</p>}
      {[...pool.stocks].map(([code,{node,paths}]) => <div key={code} style={{padding:"10px 0",borderBottom:"1px solid #e4e9f5"}}>
        <strong>{node.title}</strong>　{code}
        {paths.map((path,i) => <div key={i}><small>{path}</small></div>)}
      </div>)}
    </section>
  </dialog>;
}
