import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { invalidateJsonMemo, readJsonMemo, statSignature } from "../../../lib/json-store.js";

export const dynamic = "force-dynamic";

const FILE_PATH = path.join(process.cwd(), "data", "market_research_progress.json");
const responseMemo = new Map();

async function readProgress() {
  const value = await readJsonMemo(FILE_PATH, { version: "1.0", completed: {} });
  return { version: value?.version || "1.0", completed: value?.completed || {} };
}

async function writeProgress(progress) {
  await mkdir(path.dirname(FILE_PATH), { recursive: true });
  const temporaryPath = `${FILE_PATH}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
  await rename(temporaryPath, FILE_PATH);
  invalidateJsonMemo(FILE_PATH);
  responseMemo.clear();
}

export async function GET(request) {
  try {
    const compact = new URL(request.url).searchParams.get("compact") === "1";
    const mode = compact ? "compact" : "full";
    const sig = (await statSignature(FILE_PATH)) ?? "missing";
    const memoKey = `${mode}|${sig}`;

    let cached = responseMemo.get(memoKey);
    if (!cached) {
      const progress = await readProgress();
      const payload = compact
        ? {
          version: progress.version,
          completed: Object.fromEntries(Object.keys(progress.completed).map((code) => [code, true])),
        }
        : progress;
      const body = JSON.stringify(payload);
      const etag = `"${createHash("sha1").update(memoKey).digest("hex").slice(0, 16)}"`;
      cached = { etag, body };
      responseMemo.clear();
      responseMemo.set(memoKey, cached);
    }

    const headers = {
      ETag: cached.etag,
      "Cache-Control": "no-cache",
    };
    const ifNoneMatch = request?.headers?.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch === cached.etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(cached.body, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const payload = await request.json();
    const codes = Array.from(new Set((payload.codes || []).map((code) => String(code).replace(/\D/g, "")).filter((code) => /^\d{6}$/.test(code))));
    if (!codes.length || codes.length > 100) {
      return NextResponse.json({ error: "codes 必须是 1 至 100 个六位股票代码" }, { status: 400 });
    }
    const current = await readProgress();
    const completed = { ...current.completed };
    const completedAt = new Date().toISOString();
    for (const code of codes) {
      completed[code] = { completed_at: completedAt, batch_id: String(payload.batch_id || "") };
    }
    const next = { version: "1.0", completed };
    await writeProgress(next);
    return NextResponse.json({ ok: true, completed: next.completed, completedCount: Object.keys(next.completed).length });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
}
