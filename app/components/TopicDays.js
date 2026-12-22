import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, History, RefreshCw } from "lucide-react";
import { emptyLevel, stats } from "../lib/topicSnapshots";

export function InitialDay({ calendar, save }) {
  const [day, setDay] = useState(calendar.latest);
  const [template, setTemplate] = useState("daily");
  const valid = calendar.days.includes(day);
  return (
    <div className="tm-init">
      <p>节点本身保留，已有子节点和笔记将一起存入初始交易日。</p>
      <label>
        初始交易日
        <input
          type="date"
          value={day}
          min={calendar.days[0]}
          max={calendar.days.at(-1)}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      {!valid && <p>请选择日历内的 A 股交易日。</p>}
      <label>
        快照模板
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="daily">普通快照</option>
          <option value="ladder">涨停梯队</option>
        </select>
      </label>
      {template === "ladder" && <p>自动补齐梯队分类。继承时把昨日股票移到待确认，保留股票笔记。</p>}
      <button className="blue" disabled={!valid} onClick={() => save(day, template)}>
        启用动态节点
      </button>
    </div>
  );
}

export function DayBar({ owner, calendar, go, action, history, sync, busy, showingEmpty }) {
  const { day, dynamic } = owner;
  const { days, latest, today, closed } = calendar;
  const i = days.indexOf(day);
  const previous = days[i - 1];
  const snap = dynamic.snapshots[day];
  const ladder = dynamic.template === "ladder";
  const canArchive = snap && (day < today || (day === today && closed)) && snap.confirmed !== false;
  return (
    <div className="tm-days tm-line">
      <CalendarDays size={16} />
      <b title={owner.title}>{owner.title}</b>
      <button
        aria-label="上一个交易日"
        title="上一个交易日"
        disabled={!previous}
        onClick={() => go(previous)}
      >
        <ChevronLeft size={16} />
      </button>
      <input
        type="date"
        aria-label="当前交易日"
        value={day || ""}
        min={days[0]}
        max={days.at(-1)}
        onChange={(e) => {
          if (e.target.value) go(e.target.value);
        }}
      />
      <button
        aria-label="下一个交易日"
        title="下一个交易日"
        disabled={i < 0 || !days[i + 1]}
        onClick={() => go(days[i + 1])}
      >
        <ChevronRight size={16} />
      </button>
      <button onClick={() => go(latest)}>回到今天</button>
      <i />
      <button
        title={previous && dynamic.snapshots[previous] ? "复制 " + previous : "上一交易日没有快照"}
        disabled={!previous || !dynamic.snapshots[previous]}
        onClick={() => action("inherit")}
      >
        继承上一交易日
      </button>
      <button onClick={() => action("blank")}>新建空白快照</button>
      {!ladder && <button onClick={() => action("template")}>使用涨停梯队</button>}
      {ladder && (
        <>
          {owner.children.some(emptyLevel) && (
            <button onClick={() => action("toggleEmpty")} title="临时显示空分类，方便添加或拖入股票">
              {showingEmpty ? "隐藏空分类" : "显示空分类"}
            </button>
          )}
          <button onClick={() => action("template")}>补齐分类</button>
          <button onClick={() => action("level")}>＋ 板数</button>
          <button
            className="chosen"
            disabled={busy || day > latest}
            onClick={sync}
            title="匹配题材内关联股票，保留手动修改"
          >
            <RefreshCw size={13} />
            {busy ? "同步中…" : "同步梯队"}
          </button>
        </>
      )}
      <button onClick={history}>
        <History size={14} />
        历史记录
      </button>
      <small>
        {!snap
          ? "未建快照"
          : snap.archived_at
            ? "已归档"
            : snap.confirmed === false || day > latest || (day === today && !closed)
              ? "暂定"
              : "待确认"}
      </small>
      {snap && !snap.archived_at && (
        <button
          disabled={!canArchive}
          title={snap.confirmed === false ? "请在收盘后重新同步" : "收盘后可归档"}
          onClick={() => action("archive")}
        >
          确认归档
        </button>
      )}
    </div>
  );
}

export function DayHistory({ owner, go }) {
  const { snapshots } = owner.dynamic;
  return (
    <>
      <p>点击日期查看快照。修改已归档内容后需重新确认。</p>
      {Object.keys(snapshots)
        .sort()
        .reverse()
        .map((day) => {
          const snap = snapshots[day];
          return (
            <button
              className={"tm-record " + (owner.day === day ? "chosen" : "")}
              key={day}
              onClick={() => go(day)}
            >
              <b>{day}</b>
              <span>
                {owner.dynamic.template === "ladder" ? snap.children.filter(n => !emptyLevel(n)).length : snap.children.length} 个分支 ·{" "}
                {snap.archived_at ? "已归档" : snap.confirmed === false ? "暂定" : "未归档"}
              </span>
              <small>修改于 {new Date(snap.updated_at).toLocaleString("zh-CN")}</small>
            </button>
          );
        })}
    </>
  );
}

const metrics = {
  total: "涨停总数",
  first: "首板",
  multi: "连板",
  highest: "最高连板",
  rate: "昨日涨停晋级率",
  broken: "断板",
  open: "炸板",
  delta: "涨停较昨日",
};
export function LadderStats({ owner, days }) {
  const [span, setSpan] = useState(5);
  const end = days.indexOf(owner.day);
  const snapshots = owner.dynamic.snapshots;
  return (
    <section className="tm-stats">
      <div className="tm-line">
        <strong>{owner.title}</strong>
        {[5, 10, 20].map((n) => (
          <button key={n} className={n === span ? "chosen" : ""} onClick={() => setSpan(n)}>
            近{n}日
          </button>
        ))}
        <small>按板数分类统计，代码去重取最高板。晋级指昨日涨停且今日增加一板。缺少记录显示 —</small>
      </div>
      <table>
        <thead>
          <tr>
            <th>交易日</th>
            {Object.values(metrics).map((label) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days
            .slice(Math.max(0, end - span + 1), end + 1)
            .reverse()
            .map((day, j) => {
              const result = stats(snapshots[day], snapshots[days[end - j - 1]]);
              return (
                <tr key={day}>
                  <td>{day}</td>
                  {Object.keys(metrics).map((k) => {
                    const value = result?.[k];
                    return (
                      <td key={k}>
                        {value == null
                          ? "—"
                          : (k === "delta" && value > 0 ? "+" : "") + value + (k === "rate" ? "%" : "")}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
        </tbody>
      </table>
    </section>
  );
}
