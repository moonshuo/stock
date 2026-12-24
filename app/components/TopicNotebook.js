import { topicId } from "../lib/topicTree";
import { useEffect, useRef, useState } from "react";
import { Plus, X, Trash2, NotebookPen } from "lucide-react";
import { collectNotes, resolveSource } from "../lib/topicNotes.js";
import "./topicNotebook.css";

export default function TopicNotebook({ node, day, topics, root, status, save, link, close, copy }) {
  const dialog = useRef(null), editor = useRef(null);
  const [query, search] = useState("");
  const [active, select] = useState(null);
  const source = node.id !== root.id && !node.stock_code ? resolveSource(node, topics) : undefined;
  const own = [...node.notes].sort((a,b) => b.date.localeCompare(a.date));
  const linked = collectNotes(source, day);
  const rows = [...own, ...linked].filter(n =>
    [n.date, n.source, n.text].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const note = rows.find(n => n.id === active) || rows[0];
  const patch = data => save(node.notes.map(n => n.id === note.id ? { ...n, ...data } : n));
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  function add() {
    const id = topicId();
    search("");
    select(id);
    save([{ id, date: day, text: "" }, ...node.notes]);
    requestAnimationFrame(() => editor.current?.focus());
  }
  return <dialog ref={dialog} className="tn-book" aria-label="复盘笔记" onCancel={close}>
    <div className="tn-head">
      <NotebookPen size={20}/><strong>复盘笔记</strong><span>{node.title}</span>
      <small>{status}</small>
      <button className="blue" onClick={add}><Plus size={16}/>添加笔记</button>
      <button aria-label="关闭笔记" onClick={close}><X size={19}/></button>
    </div>
    <div className="tn-body">
      <div className="tn-index">
        <input type="search" placeholder="搜索正文、日期或节点" aria-label="搜索笔记" value={query} onChange={e => search(e.target.value)}/>
        {node.id !== root.id && !node.stock_code && <label>关联题材
          <select value={node.noteTopicId ?? "@auto"} onChange={e => {
            link(e.target.value === "@auto" ? null : e.target.value);
            select(null);
          }}>
            <option value="@auto">自动匹配同名题材</option>
            <option value="">不关联</option>
            {node.noteTopicId && !source && <option value={node.noteTopicId}>原题材已移除</option>}
            {topics.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>}
        <div className="tn-list">
          {["当前节点", source?.title].map((title,i) => {
            if (!title) return null;
            const group = rows.filter(n => Boolean(n.source) === Boolean(i));
            return <div key={i}><h4>{title} · {group.length}</h4>
              {group.map(n => <button key={n.id} aria-pressed={note?.id === n.id} onClick={() => select(n.id)}>
                <b>{n.date}</b><span>{n.text.trim() || "空白笔记"}</span>
              </button>)}
            </div>;
          })}
        </div>
      </div>
      <div className="tn-page">
        {!note ? <div className="tn-blank">{query ? "没有找到匹配的笔记" : "暂无笔记，点击「添加笔记」开始复盘"}</div> :
          note.source ? <><strong>{note.date} · 关联笔记（只读）</strong>
            <small>{note.source}{note.snapshot && " · 快照 " + note.snapshot}</small>
            <div className="tn-read" key={note.id}>{note.text || "空白笔记"}</div></> :
          <>
            <div className="tn-tools">
              <input aria-label="笔记日期" type="date" value={note.date} onChange={e => {
                if (e.target.value) { select(note.id); patch({ date: e.target.value }); }
              }}/>
              <button disabled={!note.text.trim()} onClick={() => copy(note)}>复制为笔记子节点</button>
              <button aria-label="删除笔记" onClick={() => {
                if (confirm("删除这条复盘笔记？")) save(node.notes.filter(n => n.id !== note.id));
              }}><Trash2 size={16}/></button>
            </div>
            <textarea key={note.id} ref={editor} aria-label="复盘正文" placeholder="写下复盘记录…" value={note.text}
              onFocus={() => { select(note.id); search(""); }} onChange={e => patch({ text: e.target.value })}/>
            <small>{note.text.length} 字</small>
          </>}
      </div>
    </div>
  </dialog>;
}
