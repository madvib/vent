// packages/vent/src/sw/paths.ts — the bundle-path contract.
//
// The SW's URL space is the authority the bundler emits into: artifact keys
// (`dist/<name>.js`), OPFS paths (`vent/dist/<name>.js`), and served URLs
// (`/dist/<name>.js`) must agree, and they previously agreed six times over
// by literal coincidence across five files. This module is the single minter
// and classifier; every consumer imports it. Pure string functions only —
// no `self`, `caches`, or OPFS — so bun, document-realm, and SW-realm code
// can all import it (the SW wall forbids `sw/**` importing `../bundle*`,
// so the shared constants live here, not in the bundler).

export const DIST_URL_PREFIX = "/dist/";
export const DIAGNOSTICS_OPFS_PATH = "vent/dist/diagnostics.json";
export const IMPORTMAP_OPFS_PATH = "vent/dist/importmap.json";

/** Vent prefix hosting the ops routes. No dependencies, so the service worker closure carries it at no cost. */
export const OPS_PREFIX = "/__vent";

/** `app` -> `dist/app.js`: the stable key an entry's chunk is stored under. */
export function artifactKeyForEntry(entryName: string): string {
  return `dist/${entryName}.js`;
}

/** Split-chunk file names keep a `dist/` key, otherwise gain one. */
export function artifactKeyForFile(fileName: string): string {
  return fileName.startsWith("dist/") ? fileName : `dist/${fileName}`;
}

/**
+ * FNV-1a hex of one string. Copied from the config-cache keyer (not
+ * imported: the SW wall forbids `sw/**` importing `../bundle*`).
+ */
function hashModulePath(modulePath: string): string {
  let hash = 0x811c9dc5;
  hash ^= 0x1f;
  hash = Math.imul(hash, 0x01000193);
  for (let index = 0; index < modulePath.length; index += 1) {
    hash ^= modulePath.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
+ * `src/shared.ts` -> `dist/_mod/1a2b3c4d.js`: the collision-free key a
+ * fallback-linked module is stored under. Hashed, not flattened: readable
+ * names collide (`src/a-x.ts` vs `src/a/x.ts`), and the `_mod/` prefix
+ * keeps module keys out of the entry namespace (`app`, `custom`).
+ */
export function artifactKeyForModule(
  modulePath: string,
  used: ReadonlySet<string>,
): string {
  const hash = hashModulePath(modulePath);
  let key = `dist/_mod/${hash}.js`;
  let suffix = 2;
  while (used.has(key)) {
    key = `dist/_mod/${hash}-${suffix}.js`;
    suffix += 1;
  }
  return key;
}

/** `dist/_mod/1a2b3c4d.js` -> `/dist/_mod/1a2b3c4d.js`: served module URL. */
export function bundleUrlForArtifactKey(key: string): string {
  return `${DIST_URL_PREFIX}${key.slice("dist/".length)}`;
}

/** `dist/app.js` -> `vent/dist/app.js`: artifact keys live under `vent/`. */
export function opfsPathForArtifactKey(key: string): string {
  return `vent/${key}`;
}

/**
 * `/dist/app.js` -> `vent/dist/app.js`. Null when the URL is not a servable
 * bundle path: empty name or `..` traversal. Arbitrary nesting is allowed
 * under the artifact namespaces (`/dist/_hmr/<module path>.js`,
 * `/dist/_mod/<hash>.js`, `/dist/_preview/<name>.js`); nesting anywhere
 * else stays invalid.
 */
export function opfsPathForBundleUrl(pathname: string): string | null {
  if (!pathname.startsWith(DIST_URL_PREFIX)) return null;
  const name = pathname.slice(DIST_URL_PREFIX.length);
  if (name === "" || name.includes("..")) return null;
  if (
    name.includes("/") &&
    !name.startsWith("_hmr/") &&
    !name.startsWith("_mod/") &&
    !name.startsWith("_preview/")
  )
    return null;
  return `vent/dist/${name}`;
}

export type WorkspaceRoute =
  | { readonly kind: "bundle"; readonly name: string }
  | { readonly kind: "index" }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "invalid" };

const MODULE_SCRIPT_TAG_RE = /<script\b[^>]*>/gi;
const TYPE_MODULE_RE = /\btype\s*=\s*(?:"module"|'module'|module(?=[\s/>]))/i;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i;

function normalizeWorkspaceScriptSrc(rawSrc: string): string | null {
  const withoutQuery = rawSrc.split("?")[0]?.split("#")[0]?.trim() ?? "";
  if (
    withoutQuery === "" ||
    withoutQuery.includes("://") ||
    withoutQuery.startsWith("//") ||
    withoutQuery.startsWith("/vent/") ||
    withoutQuery.startsWith(DIST_URL_PREFIX)
  ) {
    return null;
  }
  const stripped = withoutQuery.replace(/^(?:\.\/|\/)+/, "");
  if (stripped === "" || stripped.includes("..")) return null;
  return stripped;
}

/**
 * Maps a workspace-relative module script path (e.g. `src/custom.ts`) to its
 * flat entry name under `/dist/<name>.js` (e.g. `custom`).
 */
export function entryNameForModulePath(modulePath: string): string {
  const stripped = modulePath
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/^src\//, "")
    .replace(/\.(?:tsx|ts|jsx|js|mjs)$/i, "")
    .replace(/\//g, "-");
  return stripped === "" ? "main" : stripped;
}

/**
 * Extracts workspace-relative `<script type="module" src="...">` paths from
 * an HTML document, ignoring `/vent/*`, `/dist/*`, and external URLs.
 */
export function extractHtmlModuleScripts(html: string): ReadonlyArray<string> {
  const out: Array<string> = [];
  for (const match of html.matchAll(MODULE_SCRIPT_TAG_RE)) {
    const tag = match[0];
    if (!TYPE_MODULE_RE.test(tag)) continue;
    const srcMatch = SRC_ATTR_RE.exec(tag);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (rawSrc === undefined) continue;
    const normalized = normalizeWorkspaceScriptSrc(rawSrc);
    if (normalized !== null && !out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Rewrites workspace `<script type="module" src="...">` tags in `html` to
 * their built bundle URLs via `resolveBundleUrl(normalizedSrc)`.
 */
export function rewriteHtmlModuleScripts(
  html: string,
  resolveBundleUrl: (normalizedSrc: string) => string,
): { readonly html: string; readonly rewroteCount: number } {
  let rewroteCount = 0;
  const out = html.replace(MODULE_SCRIPT_TAG_RE, (tag) => {
    if (!TYPE_MODULE_RE.test(tag)) return tag;
    const srcMatch = SRC_ATTR_RE.exec(tag);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (rawSrc === undefined) return tag;
    const normalized = normalizeWorkspaceScriptSrc(rawSrc);
    if (normalized === null) return tag;
    rewroteCount += 1;
    const nextUrl = resolveBundleUrl(normalized);
    return tag.replace(SRC_ATTR_RE, `src="${nextUrl}"`);
  });
  return { html: out, rewroteCount };
}

/**
 * Reproduces `answerWorkspace`'s routing: `/dist/*` -> bundle/invalid per the
 * three invalid conditions; `/` -> index; otherwise the sliced path, with
 * `index.html` -> index, `..` -> invalid, else file. Does NOT cover `/vent/*`,
 * method checks, or cross-origin — those stay in `answer()`.
 */
export function classifyWorkspacePath(pathname: string): WorkspaceRoute {
  if (pathname.startsWith(DIST_URL_PREFIX)) {
    const name = pathname.slice(DIST_URL_PREFIX.length);
    if (name === "" || name.includes("..")) {
      return { kind: "invalid" };
    }
    if (
      name.includes("/") &&
      !name.startsWith("_hmr/") &&
      !name.startsWith("_mod/") &&
      !name.startsWith("_preview/")
    ) {
      return { kind: "invalid" };
    }
    return { kind: "bundle", name };
  }
  const workspacePath = pathname === "/" ? "index.html" : pathname.slice(1);
  if (workspacePath === "index.html") return { kind: "index" };
  if (workspacePath.includes("..")) return { kind: "invalid" };
  return { kind: "file", path: workspacePath };
}
