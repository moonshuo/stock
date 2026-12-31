import { NextResponse } from "next/server.js";
import { normalizeCode } from "../../../lib/sectorSystem.js";
import { checkDeepSeekBalance, loadAiDecisions } from "../../../../lib/ai-topic-classifier.js";
import { loadConceptRegistry } from "../../../../lib/concept-registry.js";
import { resolveStockTopicsAsOfDate, runAutoAiClassify } from "../../../../lib/ai-auto-classify-service.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const codeParam = (searchParams.get("code") || "").trim();
    if (codeParam) {
      const asOfDate = (searchParams.get("asOfDate") || searchParams.get("date") || "").trim();
      const autoBackfill = searchParams.get("autoBackfill") !== "0";
      const resolved = await resolveStockTopicsAsOfDate({ code: codeParam, asOfDate, autoBackfill });
      return NextResponse.json(resolved);
    }
    const force = searchParams.get("refresh") === "1";
    const [balance, registry, decisions] = await Promise.all([
      checkDeepSeekBalance({ force }),
      loadConceptRegistry(),
      loadAiDecisions(),
    ]);
    return NextResponse.json({
      ok: true,
      ...balance,
      conceptCount: Object.keys(registry.concepts || {}).length,
      linkedTopicCount: Object.keys(registry.topicConceptLinks || {}).length,
      cachedDecisionCount: Object.keys(decisions.decisions || {}).length,
    });
  } catch (error) {
    return NextResponse.json({ error: `获取 AI 状态失败：${error.message}` }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const dateParam = String(body?.date || "").trim();
    const dates = Array.isArray(body?.dates) && body.dates.length
      ? body.dates
      : (dateParam ? [dateParam] : []);
    const onlyUnclassified = body?.onlyUnclassified !== false;

    let codesByDate = null;
    if (Array.isArray(body?.codes) && body.codes.length > 0 && dates.length > 0) {
      const normCodes = body.codes.map((c) => normalizeCode(c)).filter((c) => /^\d{6}$/.test(c));
      if (normCodes.length > 0) {
        codesByDate = new Map([[dates[0], normCodes]]);
      }
    }

    const result = await runAutoAiClassify({
      dates,
      codesByDate,
      onlyUnclassified,
      maxTotalStocks: Number(body?.maxTotalStocks) || 40,
      reasonOverrides: body?.reasonOverrides || null,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: `AI 智能归类失败：${error.message}` }, { status: 500 });
  }
}
