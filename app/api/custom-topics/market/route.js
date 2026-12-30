import { createHash } from "node:crypto";
import { topicCalendar } from "../../../../lib/topic-calendar.js";
import { ladderQuotes } from "../../../../lib/topic-market.js";
import { loadDailyMarket } from "../../daily-market/route.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  try {
    const data = await topicCalendar();
    const etag = `"${createHash("sha1").update(`${data.today}|${data.latest}|${data.closed}|${data.days.length}`).digest("hex").slice(0, 16)}"`;
    const headers = { ETag: etag, "Cache-Control": "no-cache" };
    const ifNoneMatch = request?.headers?.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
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
