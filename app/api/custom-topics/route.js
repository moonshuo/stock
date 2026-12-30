import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync, copyFileSync, statSync } from "node:fs";
import path from "node:path";
import { topicCalendar } from "../../../lib/topic-calendar.js";
import { invalidateJsonMemo } from "../../../lib/json-store.js";
import { validateTopics } from "../../lib/topicTree.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const file = path.join(process.cwd(), "data", "custom_topics.json");

let cachedGet = null;

function read() {
  try {
    const saved = validateTopics(JSON.parse(readFileSync(file, "utf8")));
    if (!saved.revision || typeof saved.revision !== "string") throw new Error("存档缺少版本号");
    return saved;
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, revision: "initial", topics: [] };
    throw error;
  }
}

export function GET(request) {
  try {
    let sig = "missing";
    try {
      const info = statSync(file);
      sig = `${info.size}:${info.mtimeMs}`;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!cachedGet || cachedGet.sig !== sig) {
      const data = read();
      const body = JSON.stringify(data);
      const etag = `"${createHash("sha1").update(`${sig}|${data.revision}`).digest("hex").slice(0, 16)}"`;
      cachedGet = { sig, etag, body };
    }
    const headers = {
      ETag: cachedGet.etag,
      "Cache-Control": "no-cache",
    };
    const ifNoneMatch = request?.headers?.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch === cachedGet.etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(cachedGet.body, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  let data;
  try {
    data = validateTopics(await request.json());
    function hasSnapshots(n) {
      return n.dynamic || n.children.some(hasSnapshots);
    }
    if (data.topics.some(hasSnapshots)) validateTopics(data, new Set((await topicCalendar()).days));
    if (
      typeof data.revision !== "string" ||
      !data.revision ||
      !data.base ||
      data.revision === "initial" ||
      data.revision === data.base
    )
      throw new Error("版本号无效");
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  // No await between revision check and atomic replacement in the local Node server.
  try {
    const current = read();
    // A page can close after the write but before receiving the acknowledgement.
    if (current.revision === data.revision && JSON.stringify(current.topics) === JSON.stringify(data.topics))
      return Response.json({ revision: data.revision });
    if (current.revision !== data.base) {
      return Response.json({ error: "其他窗口已更新，请导出当前备份后重新加载" }, { status: 409 });
    }
    mkdirSync(path.dirname(file), { recursive: true });
    if (current.revision !== "initial") copyFileSync(file, file + ".backup");
    writeFileSync(
      file + ".tmp",
      JSON.stringify({ version: 1, revision: data.revision, topics: data.topics }),
    );
    renameSync(file + ".tmp", file);
    cachedGet = null;
    invalidateJsonMemo(file);
    return Response.json({ revision: data.revision });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}
