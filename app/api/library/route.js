import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { sanitizeStockMap, validateSectorData } from "../../lib/sectorSystem";
import { taxonomyForPersistence } from "../../lib/libraryPersistence";
import { fileListSignature, invalidateJsonMemo, readJsonMemo, statSignature } from "../../../lib/json-store.js";

export const dynamic = "force-dynamic";

const DATA_DIR = path.join(process.cwd(), "data");
const TAXONOMY_PATH = path.join(DATA_DIR, "sector_taxonomy.json");
const STOCK_MAP_PATH = path.join(DATA_DIR, "stock_sector_map.json");
const STOCK_NAME_MAP_PATH = path.join(DATA_DIR, "stock_name_map.json");
const COLLECTIONS_PATH = path.join(DATA_DIR, "sector_collections.json");
const DAILY_THEMES_DIR = path.join(DATA_DIR, "daily_themes");

let cachedLibraryResponse = null;

async function writeJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
  invalidateJsonMemo(filePath);
}

async function writeDailyThemes(dailyThemes) {
  await mkdir(DAILY_THEMES_DIR, { recursive: true });
  await Promise.all((dailyThemes || []).map((daily) => {
    if (!daily?.date) return Promise.resolve();
    return writeJson(path.join(DAILY_THEMES_DIR, `${daily.date}.json`), daily);
  }));
}

async function readDailyThemes(knownFiles) {
  try {
    const files = knownFiles ?? (await fileListSignature(DAILY_THEMES_DIR, (file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))).files;
    const themes = await Promise.all(files.map((file) => readJsonMemo(path.join(DAILY_THEMES_DIR, file))));
    return themes.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function pruneOrphanedThemePaths(dailyThemes, taxonomy) {
  const validPaths = new Set(
    (taxonomy?.sectors || []).flatMap((primary) =>
      (primary.secondary_sectors || []).flatMap((secondary) =>
        (secondary.tertiary_sectors || []).map((tertiary) => `${primary.name}|${secondary.name}|${tertiary}`),
      ),
    ),
  );
  return (dailyThemes || []).map((daily) => ({
    ...daily,
    themes: (daily.themes || []).map((theme) => ({
      ...theme,
      related_tertiary_sectors: (theme.related_tertiary_sectors || []).filter((tertiary) =>
        validPaths.has(`${theme.primary_sector}|${theme.secondary_sector}|${tertiary}`),
      ),
    })),
  }));
}

async function getLibrarySnapshot() {
  const [taxSig, mapSig, nameSig, colSig, themeDir] = await Promise.all([
    statSignature(TAXONOMY_PATH),
    statSignature(STOCK_MAP_PATH),
    statSignature(STOCK_NAME_MAP_PATH),
    statSignature(COLLECTIONS_PATH),
    fileListSignature(DAILY_THEMES_DIR, (file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)),
  ]);
  const combined = [taxSig, mapSig, nameSig, colSig, themeDir.signature].join("||");
  if (cachedLibraryResponse?.signature === combined) {
    return cachedLibraryResponse;
  }

  const [taxonomy, stockMap, stockNames, collections, dailyThemes] = await Promise.all([
    readJsonMemo(TAXONOMY_PATH),
    readJsonMemo(STOCK_MAP_PATH, { version: "1.0", stocks: [] }),
    readJsonMemo(STOCK_NAME_MAP_PATH, { version: "1.0", names: {} }),
    readJsonMemo(COLLECTIONS_PATH, { version: "1.0", collections: [] }),
    readDailyThemes(themeDir.files),
  ]);
  const validation = validateSectorData(taxonomy, stockMap, dailyThemes);

  if (!validation.ok) {
    console.error("[sector-data] 校验失败", validation.errors);
  }
  if (validation.warnings.length) {
    console.warn("[sector-data] 校验警告", validation.warnings);
  }

  const body = JSON.stringify({
    taxonomy,
    stockMap,
    stockNames,
    collections,
    dailyThemes,
    validation,
    paths: {
      taxonomy: "data/sector_taxonomy.json",
      stockMap: "data/stock_sector_map.json",
      collections: "data/sector_collections.json",
      dailyThemes: "data/daily_themes/YYYY-MM-DD.json",
    },
  });
  const etag = `"${createHash("sha1").update(combined).digest("hex").slice(0, 16)}"`;
  cachedLibraryResponse = { signature: combined, etag, body };
  return cachedLibraryResponse;
}

export async function GET(request) {
  try {
    const snapshot = await getLibrarySnapshot();
    const ifNoneMatch = request?.headers?.get("if-none-match");
    const headers = {
      ETag: snapshot.etag,
      "Cache-Control": "no-cache",
    };
    if (ifNoneMatch && ifNoneMatch === snapshot.etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(snapshot.body, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: `读取产业分类 JSON 失败：${error.message}` },
      { status: 500 },
    );
  }
}

export async function POST(request) {
  try {
    const payload = await request.json();
    const persistedTaxonomy = await readJsonMemo(TAXONOMY_PATH);
    if (payload?.taxonomy?.version && persistedTaxonomy?.version && payload.taxonomy.version !== persistedTaxonomy.version) {
      return NextResponse.json(
        { error: "产业分类库已在其他位置更新，请刷新页面后再保存" },
        { status: 409 },
      );
    }
    const taxonomy = taxonomyForPersistence(payload.taxonomy);
    const stockMap = sanitizeStockMap(payload.stockMap || payload);
    const collections = payload.collections || await readJsonMemo(COLLECTIONS_PATH, { version: "1.0", collections: [] });
    const dailyThemes = pruneOrphanedThemePaths(
      Array.isArray(payload.dailyThemes) ? payload.dailyThemes : await readDailyThemes(),
      taxonomy,
    );
    const validation = validateSectorData(taxonomy, stockMap, dailyThemes);

    if (!validation.ok) {
      return NextResponse.json(
        { error: "数据校验失败", validation },
        { status: 400 },
      );
    }

    await Promise.all([
      writeJson(TAXONOMY_PATH, taxonomy),
      writeJson(STOCK_MAP_PATH, stockMap),
      writeJson(COLLECTIONS_PATH, collections),
      writeDailyThemes(dailyThemes),
    ]);
    cachedLibraryResponse = null;

    return NextResponse.json({
      ok: true,
      validation,
      taxonomy,
      dailyThemes,
      savedAt: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: `保存产业分类 JSON 失败：${error.message}` },
      { status: 400 },
    );
  }
}
