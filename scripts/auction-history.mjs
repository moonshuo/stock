// Merge dated opening amounts only. Optional input is a JSON array of
// {trade_date: YYYYMMDD, ts_code: 000001.SZ, amount: yuan}.
import {readdir} from "node:fs/promises";
import {readJSON,quoteDir} from "../lib/topic-quotes.js";
import {archiveDay,validCode,mergeAmounts} from "../lib/auction-archive.js";
import {topicCalendar} from "../lib/topic-calendar.js";
const {days,latest}=await topicCalendar();
const calendar=new Set(days.filter(d=>d<=latest));
const byDay=new Map();
function add(day,code,value) {
  if(!calendar.has(day)||!validCode(code)||!(Number.isFinite(value)&&value>0)) return;
  if(!byDay.has(day)) byDay.set(day,{});
  mergeAmounts(byDay.get(day),{[code]:value});
}
for(const file of await readdir(quoteDir+"/auctions").catch(e=>{if(e.code==="ENOENT")return [];throw e;})){
  if(!/^\d{6}\.json$/.test(file)) continue;
  for(const [d,v] of Object.entries(await readJSON(quoteDir+"/auctions/"+file))) add(d,file.slice(0,6),v);
}
if(process.argv[2]) for(const row of await readJSON(process.argv[2])){
  add(String(row.trade_date).replace(/^(\d{4})(\d\d)(\d\d)$/,"$1-$2-$3"),row.ts_code.split(".")[0],Number(row.amount));
}
for(const [d,v] of byDay) console.log(d,Object.keys(v).length,Object.keys(await archiveDay(d,v)).length);
