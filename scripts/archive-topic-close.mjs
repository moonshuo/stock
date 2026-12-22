import { topicCalendar } from "../lib/topic-calendar.js";
import { archiveClose, readJSON } from "../lib/topic-quotes.js";
import { associatedCodes } from "../app/lib/topicSnapshots.js";
import { validateTopics } from "../app/lib/topicTree.js";

const { days, today, latest, closed } = await topicCalendar();
const data = await readJSON("data/custom_topics.json");
const codes = data
  ? [...new Set(validateTopics(data).topics.flatMap((t) => associatedCodes(t, { day: today })))]
  : [];
if (!codes.length || today !== latest || !closed) {
  console.log(new Date().toISOString(), "未到交易日收盘或没有题材股票", today, codes.length);
} else {
  const result = await archiveClose(today, codes, days.filter((day) => day <= today).slice(-5));
  console.log(new Date().toISOString(), JSON.stringify(result));
  if (result.missing.length || result.errors.length) process.exitCode = 1;
}
