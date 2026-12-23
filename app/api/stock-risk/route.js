import {readFile, mkdir, writeFile, unlink} from "node:fs/promises";
import path from "node:path";
import {riskSummary} from "../../../lib/riskSummary.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const dir = path.join(process.cwd(), "data", "risk_cache");
export async function GET(request) {
  const codes = [...new Set((new URL(request.url).searchParams.get("codes") || "").split(","))];
  if (codes.length > 100 || codes.some(c => !/^\d{6}$/.test(c))) return Response.json({}, {status:400});
  const pairs = await Promise.all(codes.map(async code => {
    try {
      const row = JSON.parse(await readFile(path.join(dir, code + ".json"), "utf8"));
      if (row.stock_code === code) return [code, riskSummary(row)];
    } catch {}
    return [code, riskSummary(null)];
  }));
  return Response.json(Object.fromEntries(pairs), {headers:{"Cache-Control":"no-store"}});
}

export async function POST(request) {
  if (request.headers.get("x-risk-refresh") !== "1" ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
    return Response.json({}, {status:403});
  await mkdir(dir, {recursive:true});
  try {
    await writeFile(path.join(dir, "cooldown-"+Math.floor(Date.now()/300000)), "", {flag:"wx"});
  } catch(e) {
    if(e.code === "EEXIST") return Response.json({}, {status:429});
    throw e;
  }
  await unlink(path.join(dir, "cooldown-"+(Math.floor(Date.now()/300000)-1))).catch(()=>{});
  await writeFile(path.join(dir,"refresh"),"1");
  return Response.json({queued:true},{status:202});
}
