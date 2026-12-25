import {execFileSync} from "node:child_process";
import {homedir} from "node:os";
import {readdir} from "node:fs/promises";
import {archiveDay,archiveFile} from "../lib/auction-archive.js";
import {readJSON,quoteDir,saveJSON} from "../lib/topic-quotes.js";
import {topicCalendar} from "../lib/topic-calendar.js";

const {days,latest}=await topicCalendar();
const allowed=new Set(days.filter(d=>d<=latest));
const local=(await readdir(quoteDir+"/market-open")).map(f=>f.replace(/\.json$/,"")).filter(d=>allowed.has(d));
if(process.argv[2]==="--receive"){
  const request=process.env.SSH_ORIGINAL_COMMAND;
  if(request==="list") console.log(JSON.stringify(local));
  else {
    if(!allowed.has(request)) throw Error("Invalid trading day");
    let data="";
    for await(const chunk of process.stdin){
      data+=chunk;
      if(data.length>300000) throw Error("Oversized archive");
    }
    const values=JSON.parse(data);
    if(!values || typeof values!=="object" || Array.isArray(values) || Object.keys(values).length>10000) throw Error("Invalid archive");
    console.log(JSON.stringify(await archiveDay(request,values)));
  }
} else {
  const remote=(cmd,input="")=>JSON.parse(execFileSync("ssh",["-i",homedir()+"/.ssh/stock_auction_sync",
    "-o","IdentitiesOnly=yes","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ConnectTimeout=10",
    "-F",homedir()+"/.ssh/stock_auction_config","stock-auction",cmd],{input,timeout:30000,encoding:"utf8"}));
  const all=[...new Set([...local,...remote("list").filter(d=>allowed.has(d))])].sort();
  for(const day of process.argv.includes("--recent") ? all.slice(-8) : all){
    const here=await readJSON(archiveFile(day)) || {};
    const there=remote(day,JSON.stringify(here));
    const result=await archiveDay(day,there);
    const conflicts=Object.keys(result).filter(c=>there[c]!==result[c]);
    console.log(day,Object.keys(result).length,"冲突",conflicts.length);
    if(conflicts.length) {
      const file=quoteDir+"/market-open/conflicts-"+day+".json";
      const discrepancies=await readJSON(file) || {};
      for(const code of conflicts){
        if(!Number.isFinite(there[code]) || there[code]<=0) throw Error("无效远端金额");
        discrepancies[code] ??= {local:result[code],server:there[code]};
        result[code]=there[code];
      }
      await saveJSON(file,discrepancies);
      await saveJSON(archiveFile(day),result);
    }
  }
}
