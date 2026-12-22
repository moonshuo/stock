import { topicCalendar } from "../../../../lib/topic-calendar.js";
import { ladderQuotes } from "../../../../lib/topic-market.js";
import { loadDailyMarket } from "../../daily-market/route.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return Response.json(await topicCalendar());
  } catch (error) {
    return Response.json({ error: error.message }, { status: 503 });
  }
}

export async function POST(request) {
  try {
    const { date, codes } = await request.json();
    const { days, latest } = await topicCalendar();
    if (
      !days.includes(date) ||
      date > latest ||
      !Array.isArray(codes) ||
      !codes.length ||
      !codes.every((c) => typeof c === "string" && /^\d{6}$/.test(c))
    )
      throw Error("请检查交易日和关联股票");
    return Response.json(await ladderQuotes(days, date, codes, loadDailyMarket));
  } catch (error) {
    return Response.json({ error: error.message }, { status: 422 });
  }
}
