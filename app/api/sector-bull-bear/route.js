import { createHash } from "node:crypto";
import { NextResponse } from "next/server.js";
import { loadMarketBullBearContext } from "../../../lib/sector-bull-bear-service.js";
import { BULL_BEAR_VERSION } from "../../../lib/sector-bull-bear.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const RESPONSE_LRU_LIMIT = 40;
const responseMemo = new Map();

function touchResponseMemo(key, entry) {
  if (responseMemo.has(key)) responseMemo.delete(key);
  responseMemo.set(key, entry);
  while (responseMemo.size > RESPONSE_LRU_LIMIT) {
    responseMemo.delete(responseMemo.keys().next().value);
  }
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = (searchParams.get("date") || "").trim();
    const codeParam = (searchParams.get("code") || "").replace(/\D/g, "").slice(-6);
    const groupParam = (searchParams.get("group") || "").trim();
    const ifNoneMatch = request?.headers?.get("if-none-match");

    const ctx = await loadMarketBullBearContext(dateParam);
    const modeKey = codeParam
      ? `code:${codeParam}`
      : groupParam
        ? `group:${groupParam}`
        : "overview";
    const memoKey = `${ctx.memoKey}|${modeKey}`;

    const cached = responseMemo.get(memoKey);
    if (cached) {
      touchResponseMemo(memoKey, cached);
      const headers = { ETag: cached.etag, "Cache-Control": "no-cache" };
      if (ifNoneMatch && ifNoneMatch === cached.etag) {
        return new NextResponse(null, { status: 304, headers });
      }
      return new NextResponse(cached.body, {
        status: 200,
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
      });
    }

    let payload;
    if (codeParam) {
      payload = {
        version: BULL_BEAR_VERSION,
        ...ctx.getStockUnionReport(codeParam, { minScore: 50, maxItems: 25 }),
      };
    } else if (groupParam) {
      const report = ctx.getGroupReport(groupParam, { minScore: 50, maxItems: 25 });
      if (!report) {
        return NextResponse.json({ error: `未找到板块或题材：${groupParam}` }, { status: 404 });
      }
      payload = {
        version: BULL_BEAR_VERSION,
        ...report,
      };
    } else {
      payload = ctx.getActiveOverview();
    }

    const body = JSON.stringify(payload);
    const etag = `"${createHash("sha1").update(memoKey).digest("hex").slice(0, 16)}"`;
    touchResponseMemo(memoKey, { etag, body });

    const headers = { ETag: etag, "Cache-Control": "no-cache" };
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(body, {
      status: 200,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    return NextResponse.json({ error: `板块多空评分计算失败：${error.message}` }, { status: 500 });
  }
}
