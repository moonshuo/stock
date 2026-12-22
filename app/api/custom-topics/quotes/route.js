import { topicCalendar } from "../../../../lib/topic-calendar.js";
import { topicBars } from "../../../../lib/topic-bars.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  try {
    const { date, codes, count = 1 } = await request.json();
    if (
      !Array.isArray(codes) ||
      !codes.length ||
      !codes.every((c) => typeof c === "string" && /^\d{6}$/.test(c)) ||
      ![1, 20, 60].includes(count) ||
      (count > 1 && codes.length !== 1)
    )
      return Response.json({ error: "股票或日期窗口无效" }, { status: 400 });
    return Response.json(await topicBars(await topicCalendar(), date, [...new Set(codes)], count));
  } catch (e) {
    return Response.json({ error: e.message }, { status: 503 });
  }
}
