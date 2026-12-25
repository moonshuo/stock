import { spawnSync } from "node:child_process";
import { topicCalendar } from "../lib/topic-calendar.js";

const {latest,today}=await topicCalendar();
function run(name,...args) {
  const result=spawnSync(process.execPath,["scripts/"+name+".mjs",...args],{stdio:"inherit"});
  if(result.error) throw result.error;
  return result.status===0;
}
// Retry sync after collection even if a sleeping laptop missed the server run.
const synced=run("sync-auctions","--recent");
if(latest===today && !run("collect-auctions","--daily")) process.exitCode=1;
if(!run("sync-auctions",...(synced ? ["--recent"] : []))) process.exitCode=1;
