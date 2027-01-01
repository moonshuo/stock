import { NextResponse } from "next/server";
import { runStrategyBacktest } from "../../../lib/strategy-backtest-service.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get("startDate") || "";
    const endDate = searchParams.get("endDate") || "";
    const days = Number(searchParams.get("days")) || 22;
    const initialCapital = searchParams.has("initialCapital") ? Number(searchParams.get("initialCapital")) : 100000;
    const positionFraction = searchParams.has("positionFraction") ? Number(searchParams.get("positionFraction")) : 0.25;
    const minGrade = searchParams.get("minGrade") === "A" ? "A" : "S";
    const feeRate = searchParams.has("feeRate") ? Number(searchParams.get("feeRate")) : 0.0001;
    const firstExhaustionSellRatio = searchParams.has("firstExhaustionSellRatio")
      ? Number(searchParams.get("firstExhaustionSellRatio"))
      : 0.5;

    const payload = await runStrategyBacktest({
      startDateParam: startDate,
      endDateParam: endDate,
      days,
      initialCapital,
      positionFraction,
      minGrade,
      feeRate,
      firstExhaustionSellRatio,
    });

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err?.message || "策略回测执行失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
