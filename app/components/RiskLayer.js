import {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";

const palette = {
  "-1":["数据未知","#F3F4F6","#9CA3AF"],
  1:["风险关注","#FEF3C7","#D6A126"],
  2:["高风险","#FFEDD5","#EA8838"],
  3:["极高风险","#FEE2E2","#E56565"],
};
const api = "/api/stock-risk";
export function useRiskLayer(topics) {
  const [enabled,setEnabled] = useState(true);
  const [data,setData] = useState({});
  const [popup,setPopup] = useState(null);
  const [message,setMessage] = useState("");
  const details=useRef(null);
  const codes=new Set();
  function visit(n) {
    if (/^\d{6}$/.test(n.stock_code)) codes.add(n.stock_code);
    n.children?.forEach(visit);
    Object.values(n.dynamic?.snapshots || {}).forEach(s => s.children?.forEach(visit));
  }
  topics?.forEach(visit);
  const key=[...codes].sort().join(",");
  useEffect(()=>{
    try {setEnabled(localStorage.getItem("topic.risk") !== "off");} catch {}
  },[]);
  useEffect(()=>{
    if (!popup) return;
    function dismiss(event) {
      if (details.current?.contains(event.target) || event.target.closest?.(".topic-risk-icon")) return;
      setPopup(null);
    }
    function escape(event) {
      if (event.key === "Escape") setPopup(null);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape);
    };
  },[popup]);
  useEffect(()=>{
    if(!enabled || !key) return;
    let live=true;
    async function read() {
      const results={};
      const ids=key.split(",");
      while(ids.length) {
        try {
          const r=await fetch(api+"?codes="+ids.splice(0,100).join(","),{cache:"no-store"});
          if(r.ok) Object.assign(results,await r.json());
        } catch {}
      }
      if(live) setData(results);
    }
    read();
    const interval=setInterval(read,30000);
    return ()=>{live=false; clearInterval(interval);};
  },[key,enabled]);
  async function refresh() {
    try {
      const r=await fetch(api,{method:"POST",headers:{"x-risk-refresh":"1"}});
      setMessage(r.ok?"已排队，完成后自动更新":r.status===429?"5 分钟内已请求":"刷新失败");
    } catch {setMessage("刷新失败");}
    setTimeout(()=>setMessage(""),8000);
  }
  function layer(n) {
    const row=data[n.stock_code];
    const level=row?.level ?? -1;
    if(!enabled || !n.stock_code || level===0) return {};
    const [label,background,borderColor]=palette[level];
    const show=e=>{
      if (popup?.id === n.id) return setPopup(null);
      const r=e.currentTarget.getBoundingClientRect();
      setPopup({id:n.id,code:n.stock_code,title:n.title,x:Math.max(8,Math.min(innerWidth-346,r.left)),y:Math.max(8,Math.min(innerHeight-330,r.bottom+4))});
    };
    return {style:{background,borderColor},
      badge:<button type="button" aria-label={label+"，查看公告"} aria-expanded={popup?.id === n.id} className="topic-risk-icon"
        style={{position:"absolute",right:-6,top:-6,width:17,height:17,padding:0,display:"grid",placeItems:"center",
          background,border:"1px solid "+borderColor,borderRadius:20,color:"#3f4146",fontSize:12,lineHeight:1,zIndex:3}}
        onPointerDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
        onClick={e=>{e.stopPropagation(); show(e);}}>{level===-1?"?":"!"}</button>};
  }
  const row=data[popup?.code];
  const label=palette[row?.level??-1]?.[0];
  const controls=<>
    <button aria-pressed={enabled} onClick={()=>{try {localStorage.setItem("topic.risk",enabled?"off":"on");} catch {}setEnabled(!enabled);setPopup(null);}}>风险标记 · {enabled?"开":"关"}</button>
    <button onClick={refresh} title="巨潮资讯 · 首次回溯三年，之后每日更新">刷新风险</button>
    {message && <small role="status">{message}</small>}
    {enabled && popup && label && createPortal(<aside role="dialog" aria-label="风险详情"
      ref={details}
      style={{position:"fixed",left:popup.x,top:popup.y,zIndex:100000,width:"min(330px,94vw)",boxSizing:"border-box",maxHeight:"min(315px,90vh)",overflow:"auto",background:"white",color:"#17243b",padding:16,borderRadius:12,border:"1px solid #dce2ef",boxShadow:"0 6px 24px #132e5a25",fontSize:14,lineHeight:1.65}}>
      <button style={{float:"right"}} aria-label="关闭" onClick={()=>setPopup(null)}>×</button>
      <b>{row?.name||popup.title} {popup.code} · {label}</b>
      {(!row||row.error) && <div>{row?.error||"等待扫描或连接失败"}，请勿视为无风险。</div>}
      <div>更新 {row?.updated?new Date(row.updated).toLocaleString("zh-CN"):"待核验"}</div>
      {row?.events?.map((e,i)=><section key={i} style={{borderTop:"1px solid #eee",marginTop:8,paddingTop:6}}>
        <b>{e.risk_reason}</b><div>{e.case_status}{e.risk_type==="调查" && (" · 立案日期 "+(e.filing_date||"未披露")+(e.received_date?" · 收到告知书 "+e.received_date:""))}</div>
        <div>最新进展 · {e.latest_progress}</div>
        <a href={e.source_url} target="_blank" rel="noopener noreferrer">{e.announcement_date} 查看原始公告 ↗</a>
      </section>)}
      <small>巨潮资讯 · 自动筛查供核对，立案不等于违法认定。</small>
    </aside>, document.body)}
  </>;
  return {controls,layer};
}
