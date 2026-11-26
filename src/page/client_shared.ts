// packages/vent/src/page/client_shared.ts — small guards, deadlines, and map helpers for the page client.
//
// Extracted from client.ts without behavior change.

import { normalizeImportTargets } from "../bundle/bundle.ts";
import type { Diagnostic } from "../bundle/compatibility.ts";
import type { ConfigCache } from "../bundle/config_cache.ts";
import type { Discovery, ImportMap, LockShape } from "../resolve/mod.ts";
import type { OpfsStore } from "../opfs/opfs.ts";
import type { ConfigInputs } from "./client_types.ts";

export function isObjectRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isResolveIdFn(
  value: unknown,
): value is (id: string, imp?: string) => unknown {
  return typeof value === "function";
}

export function isDiagnostic(value: unknown): value is Diagnostic {
  if (typeof value !== "object" || value === null) return false;
  if (!("code" in value) || typeof value.code !== "string") return false;
  if (!("path" in value) || typeof value.path !== "string") return false;
  if (!("message" in value) || typeof value.message !== "string") return false;
  return true;
}

/** A config build that stalls must surface, never freeze the rebuild queue. */
export const CONFIG_EVAL_DEADLINE_MS = 20_000;
/** A workspace bundle that stalls must surface, never hang the rebuild. */
export const BUNDLE_DEADLINE_MS = 180_000;

/**
 * Evaluates a config, retrying once when the build stalls. `@rolldown/browser`
 * starts a global WASM async runtime per build and shuts it down on close;
 * repeated build lifecycles occasionally leave `generate()` unsettled. A
 * fresh build usually settles, and the deadline keeps either attempt bounded.
 */
export async function readConfigEvaluation<T>(
  cache: ConfigCache<T, ConfigInputs>,
  key: string,
  input: ConfigInputs,
  label: string,
): Promise<T> {
  try {
    return await withDeadline(cache.read(key, input), label);
  } catch {
    cache.delete(key);
    return withDeadline(cache.read(key, input), `${label} (retry)`);
  }
}
export async function withDeadline<T>(
  work: Promise<T>,
  label: string,
  budgetMs: number = CONFIG_EVAL_DEADLINE_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `${label} did not settle within ${budgetMs / 1000}s (the browser bundler runtime stalled)`,
          ),
        ),
      budgetMs,
    );
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refreshes an evaluation's VFS map with current workspace bytes: changed
 * and added files overwrite, removed files delete. The map's readers are
 * the evaluation's plugin closures during the app build — after the sync
 * they observe this rebuild, never eval time.
 */
export function syncSnapshot(
  snapshot: Map<string, string> | null,
  files: Readonly<Record<string, string>>,
): void {
  if (snapshot === null) return;
  for (const [path, text] of Object.entries(files)) {
    if (snapshot.get(path) !== text) snapshot.set(path, text);
  }
  // Snapshot the keys first: deleting during iteration skips entries.
  const known = [...snapshot.keys()];
  for (const path of known) {
    if (files[path] === undefined) snapshot.delete(path);
  }
}
export function base64Decode(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const BINARY_EXT_RE =
  /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|wasm|mp4|webm|mp3|wav|pdf|zip|tar|gz)$/i;

export function isTextPath(path: string): boolean {
  return !BINARY_EXT_RE.test(path);
}

const CONFIG_FILE_NAMES: ReadonlySet<string> = new Set([
  "vent.config.ts",
  "vent.config.js",
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mts",
]);

export function isConfigFileName(path: string): boolean {
  const slash = path.lastIndexOf("/");
  return CONFIG_FILE_NAMES.has(slash === -1 ? path : path.slice(slash + 1));
}

/**
 * Merges a demand-round discovery into the working lock: pins union (the
 * round's wins), map imports union (subpath keys like `pkg/index.css`
 * land beside bare keys), scopes union per scope. In-memory only — the
 * same provisional status as the `add()` loop's extended lock.
 */
export function withDemandMap(
  lock: LockShape,
  discovery: Discovery,
): LockShape {
  const mergedScopes: Record<string, Record<string, string>> = {};
  for (const [scope, entries] of Object.entries(lock.map.scopes ?? {})) {
    mergedScopes[scope] = { ...entries };
  }
  for (const [scope, entries] of Object.entries(discovery.map.scopes ?? {})) {
    mergedScopes[scope] = { ...mergedScopes[scope], ...entries };
  }
  return {
    version: lock.version,
    provider: lock.provider,
    conditions: lock.conditions,
    pins: { ...lock.pins, ...discovery.pins },
    map: {
      imports: { ...lock.map.imports, ...discovery.map.imports },
      ...(Object.keys(mergedScopes).length === 0
        ? {}
        : { scopes: mergedScopes }),
    },
  };
}

/**
 * Merges host-pinned `vent.json#importMap` entries over a registry map so
 * probes see what the bundler sees (same guarded parse as the bundler's
 * custom-map merge). Without it, custom-mapped specs probe as false
 * `resolve-error` refusals.
 */
export async function probeMapWithCustomEntries(
  active: OpfsStore,
  map: ImportMap,
): Promise<ImportMap> {
  const ventJson = await active.readText("vent.json");
  if (!ventJson.ok) return map;
  try {
    const parsed: unknown = JSON.parse(ventJson.value);
    if (!isObjectRecord(parsed)) return map;
    const custom = parsed["importMap"];
    if (!isObjectRecord(custom)) return map;
    const imports: Record<string, string> = {
      ...map.imports,
      ...normalizeImportTargets(custom, {}),
    };
    return map.scopes === undefined
      ? { imports }
      : { imports, scopes: map.scopes };
  } catch {
    return map;
  }
}
