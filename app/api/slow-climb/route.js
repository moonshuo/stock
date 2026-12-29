import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const OUTPUT_DIR = path.join(ROOT, "output", "slow_climb");
const STOCK_MAP_PATH = path.join(ROOT, "data", "stock_sector_map.json");

let cachedSectorLookup = null;
let cachedSectorMtime = 0;

function resolvePythonExecutable() {
  const candidates = [
    process.env.SLOW_CLIMB_PYTHON,
    process.env.STOCK_PICKER_PYTHON,
    path.join(ROOT, ".venv-uptrend312", "bin", "python"),
    path.join(ROOT, ".venv-uptrend", "bin", "python"),
    "python3",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin === "python3" || existsSync(bin)) return bin;
  }
  return "python3";
}

function validIsoDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

async function loadSectorLookup() {
  try {
    const raw = await readFile(STOCK_MAP_PATH, "utf8");
    if (cachedSectorLookup && raw.length === cachedSectorMtime) return cachedSectorLookup;
    const payload = JSON.parse(raw);
    const map = new Map();
    for (const stock of payload?.stocks || []) {
      const code = String(stock.code || "").padStart(6, "0").slice(-6);
      const firstCls = (stock.classifications || [])[0] || {};
      map.set(code, {
        primary: stock.primary_sector || firstCls.primary_sector || "",
        secondary: firstCls.secondary_sector || "",
        tertiary: (firstCls.tertiary_sectors || [])[0] || "",
        product_tags: (stock.product_tags || []).slice(0, 4),
      });
    }
    cachedSectorLookup = map;
    cachedSectorMtime = raw.length;
    return map;
  } catch {
    return new Map();
  }
}

async function listAvailableSnapshots() {
  try {
    const names = await readdir(OUTPUT_DIR);
    return names
      .filter((name) => /^slow_climb_\d{8}\.json$/.test(name))
      .map((name) => {
        const d = name.slice(11, 19);
        return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
      })
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

async function enrichPayload(payload) {
  const sectorMap = await loadSectorLookup();
  const availableDates = await listAvailableSnapshots();
  const compact = String(payload?.as_of_date || "").replace(/-/g, "");
  const candidates = (payload?.candidates || []).map((item) => ({
    ...item,
    sector: sectorMap.get(item.code) || null,
  }));
  return {
    ...payload,
    candidates,
    available_dates: availableDates,
    downloads: compact
      ? {
          xlsx: `/api/slow-climb?action=download&date=${payload.as_of_date}&format=xlsx`,
          csv: `/api/slow-climb?action=download&date=${payload.as_of_date}&format=csv`,
        }
      : null,
  };
}

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const action = params.get("action") || "snapshot";
  const requestedDate = params.get("date") || "";

  if (requestedDate && !validIsoDate(requestedDate)) {
    return NextResponse.json({ error: "日期格式无效，请使用 YYYY-MM-DD" }, { status: 400 });
  }

  if (action === "download") {
    const format = params.get("format") === "csv" ? "csv" : "xlsx";
    const available = await listAvailableSnapshots();
    const targetDate = requestedDate || available[0];
    if (!targetDate) {
      return NextResponse.json({ error: "尚无已生成的慢牛爬坡报表，请先运行一次选股扫描" }, { status: 404 });
    }
    const compact = targetDate.replace(/-/g, "");
    const filename = `slow_climb_${compact}.${format}`;
    const filePath = path.join(OUTPUT_DIR, filename);
    if (!existsSync(filePath)) {
      return NextResponse.json({ error: `未找到报表文件: ${filename}` }, { status: 404 });
    }
    const buffer = await readFile(filePath);
    const contentType =
      format === "csv"
        ? "text/csv; charset=utf-8"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    return new Response(buffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const availableDates = await listAvailableSnapshots();
  const targetDate = requestedDate || availableDates[0];
  if (!targetDate) {
    return NextResponse.json({
      empty: true,
      available_dates: [],
      candidates: [],
      summary: null,
      message: "暂无本地已保存快照，请点击“运行全市场扫描”生成最新榜单。",
    });
  }

  const snapshotPath = path.join(OUTPUT_DIR, `slow_climb_${targetDate.replace(/-/g, "")}.json`);
  if (!existsSync(snapshotPath)) {
    return NextResponse.json({
      empty: true,
      as_of_date: targetDate,
      available_dates: availableDates,
      candidates: [],
      summary: null,
      message: `未找到 ${targetDate} 的本地快照，请点击“运行全市场扫描”计算该日榜单。`,
    });
  }

  try {
    const raw = JSON.parse(await readFile(snapshotPath, "utf8"));
    return NextResponse.json(await enrichPayload(raw));
  } catch (error) {
    return NextResponse.json({ error: `读取快照失败：${error.message}` }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const date = body.date ? String(body.date).trim() : "";
    if (date && !validIsoDate(date)) {
      return NextResponse.json({ error: "日期格式无效，请使用 YYYY-MM-DD" }, { status: 400 });
    }

    const minCircMv = Number.isFinite(Number(body.min_circ_mv)) ? Number(body.min_circ_mv) : 30;
    const maxCircMv = Number.isFinite(Number(body.max_circ_mv)) ? Number(body.max_circ_mv) : 300;
    const minScore = Number.isFinite(Number(body.min_score)) ? Number(body.min_score) : 65;
    const workers = Math.min(16, Math.max(1, Number(body.workers) || 8));

    if (minCircMv < 0 || maxCircMv <= minCircMv) {
      return NextResponse.json({ error: "流通市值区间设置无效" }, { status: 400 });
    }

    const args = [
      "-m",
      "slow_climb.main",
      "--json-stdout",
      "--min-circ-mv",
      String(minCircMv),
      "--max-circ-mv",
      String(maxCircMv),
      "--min-score",
      String(minScore),
      "--workers",
      String(workers),
    ];
    if (date) args.push("--date", date);
    if (body.include_chinext) args.push("--include-chinext");
    if (body.include_star) args.push("--include-star");
    if (body.include_bse) args.push("--include-bse");
    if (body.refresh) args.push("--refresh");
    if (body.local_only) args.push("--local-only");

    const pythonBin = resolvePythonExecutable();
    const { stdout } = await execFileAsync(pythonBin, args, {
      cwd: ROOT,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 600_000,
    });

    const parsed = JSON.parse(stdout);
    return NextResponse.json(await enrichPayload(parsed));
  } catch (error) {
    if (error?.killed || error?.signal === "SIGTERM") {
      return NextResponse.json(
        {
          error: "慢牛爬坡选股执行超时（超过 600 秒），已保存 SQLite 同步断点，请重新点击“运行全市场扫描”从断点继续。",
        },
        { status: 504 },
      );
    }
    const detail = error?.stderr ? `${error.message} (${String(error.stderr).trim().slice(-240)})` : error.message;
    return NextResponse.json({ error: `慢牛爬坡选股执行失败：${detail}` }, { status: 500 });
  }
}
