"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./FactGate.module.css";

const phrase = "只做事实分析";

export default function FactGate({ children }) {
  const [confirmed, setConfirmed] = useState(false);
  const [value, setValue] = useState("");
  const [composing, setComposing] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const input = useRef(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  // Keep the dashboard and its global shortcuts unmounted until confirmation.
  if (confirmed) return children;

  const ready = !composing && value === phrase;
  function rejectTransfer(event) {
    event.preventDefault();
    setBlocked(true);
    input.current.focus();
  }

  return (
    <div className={styles.screen} onPaste={rejectTransfer} onDrop={rejectTransfer}
      onDragOver={event => event.preventDefault()}>
      <form className={styles.card} role="dialog" aria-modal="true" aria-labelledby="fact-title"
        onSubmit={event => {
          event.preventDefault();
          if (ready && input.current.value === phrase) setConfirmed(true);
        }}>
        <h1 id="fact-title">{phrase}</h1>
        <label htmlFor="fact-input">请手动输入上方六个字，确认后进入。</label>
        <input id="fact-input" ref={input} value={value} autoComplete="off" spellCheck={false}
          aria-describedby="fact-hint"
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={event => {
            if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
              event.preventDefault();
            }
          }}
          onChange={event => {
            setBlocked(false);
            setValue(event.target.value);
          }} />
        <div id="fact-hint" className={styles.hint} role="status">
          {blocked ? "请手动输入，不支持粘贴或拖入。" :
            !composing && value && !phrase.startsWith(value) ? "文字不一致，请核对后再试。" : ""}
        </div>
        <button type="submit" disabled={!ready}>确认进入</button>
      </form>
    </div>
  );
}
