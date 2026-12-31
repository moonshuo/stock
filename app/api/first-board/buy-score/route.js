import { createHash } from "node:crypto";
import { NextResponse } from "next/server.js";
import {
  computeSingleDayBuyScore,
  runMultiDayBuyBacktest,
} from "../../../../lib/first-board-buy-service.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const RESPONSE_LRU_LIMIT = 24;
const responseMemo = new Map();

function touchMemo(key, val) {
  if (responseMemo.has(key)) responseMemo.delete(key);
  responseMemo.set(key, val);
  while (responseMemo.size > RESPONSE_LRU_LIMIT) {
    responseMemo.delete(responseMemo.keys().next().value);
  }
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const isBacktest = searchParams.get("backtest") === "1";
    const includeAllWatch = searchParams.get("includeAll") === "1";
    const ifNoneMatch = request?.headers?.get("if-none-match");

    if (isBacktest) {
      const days = Math.max(3, Math.min(120, Number(searchParams.get("days")) || 15));
      const startDate = (searchParams.get("startDate") || "").trim();
      const endDate = (searchParams.get("endDate") || "").trim();
      const payload = await runMultiDayBuyBacktest({
        startDateParam: startDate,
        endDateParam: endDate,
        days,
        includeAllWatch,
      });
      const body = JSON.stringify(payload);
      const etag = `"${createHash("sha1").update(body.slice(0, 4096)).update(String(body.length)).digest("hex").slice(0, 16)}"`;
      if (ifNoneMatch && ifNoneMatch === etag) {
        return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
      }
      return new NextResponse(body, {
        status: 200,
        headers: { ETag: etag, "Cache-Control": "no-cache", "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const dateParam = (searchParams.get("date") || "").trim();
    const mode = (searchParams.get("mode") || "auto").trim();
    const saveSnapshot = searchParams.get("save") === "1";
    const forceSave = searchParams.get("forceSave") === "1";
    const snapshotSource = (searchParams.get("source") || "live").trim();
    const isForceLive = mode === "live";

    const payload = await computeSingleDayBuyScore({
      dateParam,
      mode,
      includeAllWatch,
      saveSnapshot,
      snapshotSource,
      forceSave,
    });
    const body = JSON.stringify(payload);

    if (payload.mode === "live" || isForceLive) {
      return new NextResponse(body, {
        status: 200,
        headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const etag = `"${createHash("sha1").update(body.slice(0, 4096)).update(String(body.length)).digest("hex").slice(0, 16)}"`;
    const memoKey = `${payload.signalDate}|${includeAllWatch ? 1 : 0}`;
    touchMemo(memoKey, { etag, body });
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
    }
    return new NextResponse(body, {
      status: 200,
      headers: { ETag: etag, "Cache-Control": "no-cache", "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    return NextResponse.json({ error: `买入评分计算失败：${error.message}` }, { status: 500 });
  }
}
