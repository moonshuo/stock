import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const DEFAULT_MAX_ENTRIES = 256;
const memo = new Map();
const inFlight = new Map();

function touchLru(key, value, maxEntries = DEFAULT_MAX_ENTRIES) {
  if (memo.has(key)) memo.delete(key);
  memo.set(key, value);
  while (memo.size > maxEntries) {
    const oldest = memo.keys().next().value;
    memo.delete(oldest);
  }
}

export async function statSignature(filePath) {
  try {
    const info = await stat(filePath);
    return `${info.size}:${info.mtimeMs}`;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function readJsonMemo(filePath, fallback) {
  const key = path.resolve(filePath);
  const signature = await statSignature(key);
  if (signature === null) {
    memo.delete(key);
    if (fallback !== undefined) return fallback;
    const error = new Error(`ENOENT: no such file or directory, open '${filePath}'`);
    error.code = "ENOENT";
    throw error;
  }

  const cached = memo.get(key);
  if (cached && cached.signature === signature) {
    touchLru(key, cached);
    return cached.value;
  }

  const running = inFlight.get(key);
  if (running && running.signature === signature) {
    return running.promise;
  }

  const promise = (async () => {
    const raw = await readFile(key, "utf8");
    const value = JSON.parse(raw);
    touchLru(key, { signature, value });
    return value;
  })();

  inFlight.set(key, { signature, promise });
  try {
    return await promise;
  } finally {
    if (inFlight.get(key)?.promise === promise) {
      inFlight.delete(key);
    }
  }
}

export function invalidateJsonMemo(filePath) {
  const key = path.resolve(filePath);
  memo.delete(key);
  inFlight.delete(key);
}

export async function fileListSignature(dirPath, filterFn = () => true) {
  const resolved = path.resolve(dirPath);
  let entries;
  try {
    entries = await readdir(resolved);
  } catch (error) {
    if (error?.code === "ENOENT") return { files: [], signature: "missing" };
    throw error;
  }
  const files = entries.filter(filterFn).sort();
  if (!files.length) return { files: [], signature: "empty" };
  const parts = await Promise.all(
    files.map(async (name) => {
      const sig = await statSignature(path.join(resolved, name));
      return `${name}=${sig ?? "missing"}`;
    }),
  );
  return { files, signature: parts.join("|") };
}
