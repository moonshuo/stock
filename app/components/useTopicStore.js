import { useEffect, useRef, useState } from "react";
import { validateTopics } from "../lib/topicTree";

const endpoint = "/api/custom-topics";
const draftKey = "stock-library.topic-draft";

export default function useTopicStore() {
  const [topics, setTopics] = useState(null),
    [status, setStatus] = useState("读取中");
  const state = useRef({}).current;

  function cache() {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...state.pending, inFlight: state.inFlight }));
    } catch (error) {
      setStatus("本地草稿写入失败：" + error.message);
    }
  }
  async function flush() {
    clearTimeout(state.timer);
    const data = state.pending;
    if (!data || state.inFlight) return;
    state.inFlight = data.revision;
    cache();
    setStatus("保存中…");
    try {
      const body = JSON.stringify(data);
      const res = await fetch(endpoint, {
        method: "POST",
        body,
        headers: { "Content-Type": "application/json" },
        keepalive: new Blob([body]).size < 60000,
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      state.base = data.revision;
      state.inFlight = null;
      if (state.pending === data) {
        state.pending = null;
        if (JSON.parse(localStorage.getItem(draftKey))?.revision === data.revision)
          localStorage.removeItem(draftKey);
        setStatus("已保存");
      } else {
        state.pending.base = state.base;
        cache();
        flush();
      }
    } catch (error) {
      state.inFlight = null;
      setStatus("保存失败：" + error.message);
    }
  }
  function update(next) {
    setTopics(next);
    setStatus("待保存");
    state.pending = { version: 1, topics: next, base: state.base, revision: crypto.randomUUID() };
    cache();
    clearTimeout(state.timer);
    state.timer = setTimeout(flush, 400);
  }
  useEffect(() => {
    let stopped = false;
    async function load() {
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        const saved = await res.json();
        if (stopped) return;
        if (!res.ok) throw Error(saved.error);
        const draft = JSON.parse(localStorage.getItem(draftKey));
        state.base = saved.revision;
        if (draft && draft.revision !== saved.revision) {
          validateTopics(draft);
          if ([draft.base, draft.inFlight].includes(saved.revision)) {
            update(draft.topics);
            return;
          }
          if (
            confirm(
              "存在与磁盘版本冲突的草稿。确定以草稿替换磁盘版本？取消将保留磁盘版本并把草稿另存到浏览器。",
            )
          ) {
            update(draft.topics);
            return;
          }
          localStorage.setItem(draftKey + "." + draft.revision, JSON.stringify(draft));
        }
        localStorage.removeItem(draftKey);
        setTopics(saved.topics);
        setStatus("已保存");
      } catch (error) {
        setStatus("读取失败：" + error.message);
      }
    }
    load();
    window.addEventListener("pagehide", flush);
    return () => {
      stopped = true;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  return { topics, status, update, flush };
}
