import path from "node:path";
import { readJSON, saveJSON, quoteDir } from "./topic-quotes.js";

export const validCode = code => /^(?:00[0123]|30[012]|60[0135]|68[89]|92\d|[48]\d\d)\d{3}$/.test(code);
export const archiveFile = day => path.join(quoteDir,"market-open",day+".json");

export function mergeAmounts(target, values) {
  for (const [code, amount] of Object.entries(values)) {
    if (validCode(code) && Number.isFinite(amount) && amount > 0) target[code] ??= amount;
  }
  return target;
}

export async function archiveDay(day, values) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("交易日格式错误");
  const file = archiveFile(day);
  const existing = await readJSON(file) || {};
  const before = Object.keys(existing).length;
  mergeAmounts(existing, values);
  if (Object.keys(existing).length > before) await saveJSON(file, existing);
  return existing;
}
