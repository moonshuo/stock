import { readJSON, saveJSON, retrieveRotating, quoteDir } from "../lib/topic-quotes.js";
import { topicCalendar } from "../lib/topic-calendar.js";
import { archiveDay, archiveFile, validCode } from "../lib/auction-archive.js";
import { setTimeout as wait } from "node:timers/promises";

const {days,latest,today} = await topicCalendar();
if (process.argv.includes("--daily") && latest !== today) process.exit(0);
const dates = days.filter(d => d <= latest).slice(-5);
const codes = [...new Set((await readJSON("data/stock_sector_map.json")).stocks.map(s => s.code))];
if (codes.some(c => !validCode(c))) throw Error("存在未识别的股票代码，请更新市场范围");
if (!codes.length) throw Error("股票列表为空");
const daily = {};
for (const d of dates) daily[d] = await readJSON(archiveFile(d)) || {};
let failures=0;
for (let i=0;i<codes.length;i+=40) {
  const batch=codes.slice(i,i+40).filter(c=>dates.some(d=>!daily[d][c]));
  if (!batch.length) continue;
  const queue=[...batch], result={};
  async function worker() {
    while(queue.length) {
      const code=queue.shift();
      const cached=await readJSON(quoteDir+"/auctions/"+code+".json") || {};
      const needed=dates.filter(d=>!daily[d][code] && !cached[d]);
      result[code]=cached;
      if (!needed.length) continue;
      try {
        result[code]={...await retrieveRotating(code,needed),...cached};
      } catch(error) {
        if(failures++ % 100 === 0) console.warn(code,error.message);
      }
      await wait(150);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  for(const day of dates) {
    daily[day]=await archiveDay(day,Object.fromEntries(batch.map(c=>[c,result[c]?.[day]])));
  }
  if(i%400===0) console.log(i+batch.length,codes.length,failures);
}
const missing=codes.filter(c=>!daily[latest][c]);
await saveJSON(quoteDir+"/market-open/coverage-"+latest+".json",{latest,total:codes.length,failures,missing});
console.log(latest,codes.length,missing.length,failures);
if(missing.length===codes.length) process.exitCode=1;
