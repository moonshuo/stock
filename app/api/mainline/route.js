import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { stat } from "fs/promises";
import path from "path";
import { loadDailyMarket, runDailyMarketTask } from "../daily-market/route";
import { GET as getCapacityCore } from "../capacity-core/route";
import { GET as getLeader } from "../leader/route";
import { analyzeMainlines } from "../../../lib/mainline";
import { compactMainlineResult } from "../../../lib/mainline-response";
import { selectRankedCoreModuleTargets } from "../../../lib/mainline/core-module-selection";
import { getMarketDataBatch } from "../../../lib/market-data.js";
import { fileListSignature, statSignature } from "../../../lib/json-store.js";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Keep every materially resonant direction in the same request so replay
// windows cannot change whether a theme receives core-response evidence.
const AUTOMATIC_CONCURRENCY = 4;
const MAINLINE_MEMO_LIMIT = 12;
const mainlineResponseMemo = new Map();
const mainlineInFlight = new Map();

export function clearMainlineMemoryMemo() {
  mainlineResponseMemo.clear();
  mainlineInFlight.clear();
}
globalThis.__clearMainlineMemoryMemo = clearMainlineMemoryMemo;

function touchMainlineMemo(key, entry) {
  if (mainlineResponseMemo.has(key)) mainlineResponseMemo.delete(key);
  mainlineResponseMemo.set(key, entry);
  while (mainlineResponseMemo.size > MAINLINE_MEMO_LIMIT) {
    mainlineResponseMemo.delete(mainlineResponseMemo.keys().next().value);
  }
}

async function computeInputFingerprint({ date, historyStartDate, requestedPrimary, requestedSecondary, includeCoreModules, slim }) {
  const root = process.cwd();
  const compact = String(date || "").replace(/\D/g, "");
  const parquetPath = /^\d{8}$/.test(compact)
    ? path.join(root, "5分钟数据", compact.slice(0, 4), `${compact}.parquet`)
    : "";
  const [parquetSig, stockMapSig, mainlineCfgSig, cycleCfgSig, emergenceCfgSig, capCoreDir] = await Promise.all([
    parquetPath ? statSignature(parquetPath) : Promise.resolve(null),
    statSignature(path.join(root, "data", "stock_sector_map.json")),
    statSignature(path.join(root, "data", "mainline_config.json")),
    statSignature(path.join(root, "data", "cycle_config.json")),
    statSignature(path.join(root, "data", "emergence_config.json")),
    fileListSignature(path.join(root, "data", "capacity_core", date), (name) => name.endsWith(".json")),
  ]);
  return [
    date,
    historyStartDate,
    requestedPrimary,
    requestedSecondary,
    includeCoreModules ? "core1" : "core0",
    slim ? "slim1" : "slim0",
    parquetSig ?? "no-parquet",
    stockMapSig ?? "no-stock-map",
    mainlineCfgSig ?? "no-ml-cfg",
    cycleCfgSig ?? "no-cy-cfg",
    emergenceCfgSig ?? "no-em-cfg",
    capCoreDir.signature,
  ].join("||");
}

async function prewarmMissingCoreTurnover(result, targets) {
  const dates = (result.market_summary?.history_dates || []).slice(-4, -1);
  const members = [...new Map(targets.flatMap((theme) => theme.members || []).map((member) => [String(member.code), member])).values()];
  const turnover = [];
  for (const day of dates) {
    const market = await loadDailyMarket(day, { localOnly: true });
    if (market?.error) continue;
    const amounts = new Map((market.stocks || []).map((stock) => [String(stock.code), Number(stock.amount)]));
    const missing = members.filter((member) => !(Number.isFinite(amounts.get(String(member.code))) && amounts.get(String(member.code)) > 0));
    if (!missing.length) continue;
    const records = await getMarketDataBatch({ kind: "daily_turnover", date: day, members: missing, concurrency: 6 });
    turnover.push({ date: day, requested: missing.length, available: [...records.values()].filter((record) => !record.error).length });
  }
  return { dates, unique_members: members.length, turnover };
}

function marketBenchmark(payload) {
  const returns = (payload?.stocks || []).map((stock) => Number(stock.changePct)).filter(Number.isFinite).sort((left, right) => left - right);
  if (!returns.length) return null;
  const middle = Math.floor(returns.length / 2);
  return {
    median_return_pct: +(returns.length % 2 ? returns[middle] : (returns[middle - 1] + returns[middle]) / 2).toFixed(2),
    up_ratio: +(returns.filter((value) => value > 0).length / returns.length).toFixed(3),
  };
}

async function persistedSnapshotVersion(date) {
  const compact = String(date || "").replace(/\D/g, "");
  if (!/^\d{8}$/.test(compact)) return "";
  try {
    const info = await stat(path.join(process.cwd(), "5分钟数据", compact.slice(0, 4), `${compact}.parquet`));
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "";
  }
}

async function runAutomaticCoreModules(result, date) {
  // Ranking completes before this function runs. Every ranked direction with
  // a sufficient observed sample then receives both core modules, in rank
  // order, so no manual click is needed for an otherwise valid direction.
  const minimumMembers = Number(result.daily_core_module_eligibility?.minimum_valid_members) || 3;
  const targets = selectRankedCoreModuleTargets(result.all_themes || result.themes || [], minimumMembers);
  const capacity = {};
  const leader = {};
  const failures = [];
  const prewarm = await prewarmMissingCoreTurnover(result, targets);
  const queue = [...targets];
  const worker = async () => {
    while (queue.length) {
      const theme = queue.shift();
      if (!theme) return;
      const params = new URLSearchParams({ date, primary: theme.primary, secondary: theme.name });
      const key = `${date}|${theme.primary}|${theme.name}`;
      try {
        const [capacityResponse, leaderResponse] = await Promise.all([
          getCapacityCore(new Request(`http://localhost/api/capacity-core?${params}`)),
          getLeader(new Request(`http://localhost/api/leader?${params}`)),
        ]);
        const [capacityPayload, leaderPayload] = await Promise.all([capacityResponse.json(), leaderResponse.json()]);
        if (capacityResponse.ok) capacity[key] = capacityPayload;
        else failures.push({ module: "capacity", theme: `${theme.primary} / ${theme.name}`, error: capacityPayload.error || `HTTP ${capacityResponse.status}` });
        // /api/leader returns a transport wrapper.  Keeping that wrapper here
        // made the UI see an empty candidate list, then a manual re-run (which
        // unwraps it) appeared to "find" a leader.  Persist the actual result.
        if (leaderResponse.ok) leader[key] = leaderPayload.leader_analysis;
        else failures.push({ module: "leader", theme: `${theme.primary} / ${theme.name}`, error: leaderPayload.error || `HTTP ${leaderResponse.status}` });
      } catch (error) {
        failures.push({ module: "core", theme: `${theme.primary} / ${theme.name}`, error: error.message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AUTOMATIC_CONCURRENCY, targets.length) }, worker));
  return { requested: targets.length, capacity, leader, failures, prewarm, concurrency: Math.min(AUTOMATIC_CONCURRENCY, targets.length), selection: "ranked_themes_with_sufficient_data", minimum_valid_members: minimumMembers };
}

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const date = params.get("date") || "";
  const requestedPrimary = params.get("primary") || "";
  const requestedSecondary = params.get("secondary") || "";
  const historyStartDate = params.get("cycle_start_date") || "";
  const expectedSnapshotId = params.get("snapshot_id") || "";
  // A dashboard response must be bounded to the local market snapshot and
  // mainline calculation.  Capacity and leader modules can trigger hundreds
  // of historical quote/cache operations across active directions, so they
  // are opt-in rather than allowed to turn a read-only page load into an
  // unbounded batch job.  Individual module endpoints remain available.
  const includeCoreModules = params.get("include_core_modules") === "1";
  const slim = params.get("slim") === "1";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error:"date 必须为 YYYY-MM-DD" },{status:400});
  if (historyStartDate && (!/^\d{4}-\d{2}-\d{2}$/.test(historyStartDate) || historyStartDate > date)) {
    return NextResponse.json({ error:"周期起始日期必须是早于或等于截止日期的 YYYY-MM-DD" },{status:400});
  }

  const fingerprint = await computeInputFingerprint({
    date, historyStartDate, requestedPrimary, requestedSecondary, includeCoreModules, slim,
  });
  const ifNoneMatch = request?.headers?.get("if-none-match");
  const memoKey = `${fingerprint}|${expectedSnapshotId}`;
  const cached = mainlineResponseMemo.get(memoKey);
  if (cached) {
    touchMainlineMemo(memoKey, cached);
    const headers = { ETag: cached.etag, "Cache-Control": "no-cache" };
    if (ifNoneMatch && ifNoneMatch === cached.etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(cached.body, {
      status: 200,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const runCompute = async () => runDailyMarketTask(async () => {
    const initialPersistedSnapshotVersion = await persistedSnapshotVersion(date);
    const market = await loadDailyMarket(date);
    if (market?.error) return { error: market.error, snapshot: market.snapshot || null, status: market.status || 409 };
    if (expectedSnapshotId && market.snapshot_id !== expectedSnapshotId) {
      return { error: "本地主行情快照已更新，请重新读取当日涨幅后再计算主线。", expected_snapshot_id: expectedSnapshotId, current_snapshot_id: market.snapshot_id, status: 409 };
    }
    const startingSnapshotVersion = await persistedSnapshotVersion(date);
    const requestedTheme = requestedPrimary && requestedSecondary ? { primary: requestedPrimary, secondary: requestedSecondary } : undefined;
    const loadVerifiedTradingDay = (value) => loadDailyMarket(value, { strictTradingDay: true });
    let result = await analyzeMainlines(date, loadVerifiedTradingDay, { requested_theme: requestedTheme, history_start_date: historyStartDate });
    const benchmark = marketBenchmark(market);
    if (benchmark) result.market_summary = { ...result.market_summary, benchmark, quote_snapshot: market.snapshot, quote_source: market.source };
    if (includeCoreModules) {
      const automaticModules = await runAutomaticCoreModules(result, date);
      if (automaticModules.requested) result = await analyzeMainlines(date, loadVerifiedTradingDay, {
        core_evidence: automaticModules,
        requested_theme: requestedTheme,
        history_start_date: historyStartDate,
      });
      result.automatic_modules = automaticModules;
    } else {
      result.automatic_modules = {
        requested: 0,
        capacity: {},
        leader: {},
        failures: [],
        selection: "on_demand",
        message: "容量中军与题材龙头按需加载，不阻塞主线首日结果。",
      };
    }
    const endingSnapshotVersion = await persistedSnapshotVersion(date);
    if (startingSnapshotVersion && endingSnapshotVersion !== startingSnapshotVersion) {
      return { error: "主线计算期间本地行情快照已更新；旧结果已丢弃，请基于新快照重新计算。", snapshot_id: market.snapshot_id, status: 409 };
    }
    result.market_snapshot_id = market.snapshot_id;
    result.market_snapshot_version = startingSnapshotVersion || initialPersistedSnapshotVersion;
    const responseResult = compactMainlineResult(result, { slim });
    const body = JSON.stringify(responseResult);
    const etag = `"${createHash("sha1").update(memoKey + "|" + result.market_snapshot_id).digest("hex").slice(0, 16)}"`;
    return { status: 200, body, etag };
  });

  try {
    let pending = mainlineInFlight.get(memoKey);
    if (!pending) {
      pending = runCompute();
      mainlineInFlight.set(memoKey, pending);
      pending.finally(() => {
        if (mainlineInFlight.get(memoKey) === pending) mainlineInFlight.delete(memoKey);
      });
    }
    const outcome = await pending;
    if (outcome.status !== 200) {
      const { status, ...errBody } = outcome;
      return NextResponse.json(errBody, { status });
    }
    touchMainlineMemo(memoKey, { etag: outcome.etag, body: outcome.body });
    const headers = { ETag: outcome.etag, "Cache-Control": "no-cache" };
    if (ifNoneMatch && ifNoneMatch === outcome.etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(outcome.body, {
      status: 200,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    return NextResponse.json({ error: `主线识别失败：${error.message}` }, { status: 500 });
  }
}
