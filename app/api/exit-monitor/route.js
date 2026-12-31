import { NextResponse } from "next/server";
import {
  evaluateExitMonitor,
  importFromObservation,
  removeHolding,
  upsertHolding,
} from "../../../lib/exit-monitor-service.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = (searchParams.get("date") || "").trim();
    const payload = await evaluateExitMonitor({ dateParam });
    return NextResponse.json(payload);
  } catch (error) {
    return NextResponse.json({ error: `清仓提醒加载失败：${error.message}` }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || "").trim();
    const dateParam = String(body.date || "").trim();

    if (action === "add" || action === "update") {
      const saved = upsertHolding(body);
      const data = await evaluateExitMonitor({ dateParam });
      return NextResponse.json({ ok: true, holding: saved, data });
    }

    if (action === "remove") {
      const removed = removeHolding(body.code);
      const data = await evaluateExitMonitor({ dateParam });
      return NextResponse.json({ ok: true, removed, data });
    }

    if (action === "import_observation") {
      const imported = importFromObservation();
      const data = await evaluateExitMonitor({ dateParam });
      return NextResponse.json({ ok: true, ...imported, data });
    }

    return NextResponse.json({ error: `不支持的操作类型：${action}` }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: `操作失败：${error.message}` }, { status: 400 });
  }
}
