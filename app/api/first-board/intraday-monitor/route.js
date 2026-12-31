import { NextResponse } from "next/server.js";
import { getIntradayMonitorPayload } from "../../../../lib/first-board-intraday-service.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = (searchParams.get("date") || "").trim();
    const includeAllWatch = searchParams.get("includeAll") === "1";
    const timeParam = (searchParams.get("time") || "").trim();
    const refresh = searchParams.get("refresh") === "1";
    const save = searchParams.get("save") === "1";
    const forceSave = searchParams.get("forceSave") === "1";
    const source = (searchParams.get("source") || "manual").trim();

    const payload = await getIntradayMonitorPayload({
      dateParam,
      includeAllWatch,
      timeParam,
      refresh,
      save,
      forceSave,
      source,
    });
    return new NextResponse(JSON.stringify(payload), {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: `盘中监测计算失败：${error.message}` }, { status: 500 });
  }
}
