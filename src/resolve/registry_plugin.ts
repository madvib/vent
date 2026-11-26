import type { ImportMap, RegistryFetcher, RegistryPlugin } from "./mod.ts";
import { ASSET_STUB_RE, mapNodeModulesClimb } from "../bundle/assets.ts";

function isUrl(source: string): boolean {
  return source.startsWith("http://") || source.startsWith("https://");
}

/**
 * Resolves a bare specifier inside a scoped importer: the longest scope
 * prefix holding the specifier wins, exactly like a browser import map.
 * Within a scope, exact keys win over trailing-slash prefix keys (longest
 * prefix first). Unscoped importers fall back to the top-level imports
 * table, which follows the same exact-then-prefix rule.
 */
function lookupEntries(
  entries: Readonly<Record<string, string>>,
  source: string,
): string | null {
  const exact = entries[source];
  if (exact !== undefined) return exact;
  let best: string | null = null;
  let bestLength = -1;
  for (const [key, value] of Object.entries(entries)) {
    if (
      key.endsWith("/") &&
      source.startsWith(key) &&
      key.length > bestLength
    ) {
      best = `${value}${source.slice(key.length)}`;
      bestLength = key.length;
    }
  }
  return best;
}

/**
 * Resolves `name/subpath` off the mapped package root: the map pins the
 * entry file (`.../pkg@version/dist/entry.js`), but the provider serves
 * every export subpath under the package root (`.../pkg@version/subpath`).
 * Handles esm.sh (`*name@version`, `*@scope/name@version`) and jspm.io
 * (`npm:name@version`) roots alike.
 */
function subpathRoot(mapped: string): string | null {
  const match = /^(\w+:\/\/[^/]+\/\*(?:@[^/]+\/)?[^/@]+@[^/]+)\//.exec(mapped);
  if (match === null) {
    const npm = /^(\w+:\/\/[^/]+\/[^/]*npm:(?:@[^/]+\/)?[^/@]+@[^/]+)\//.exec(
      mapped,
    );
    if (npm === null) return null;
    const root = npm[1];
    return typeof root === "string" ? root : null;
  }
  const root = match[1];
  return typeof root === "string" ? root : null;
}

function scopedLookup(
  map: ImportMap,
  source: string,
  importer: string | undefined,
): string | null {
  const imports = map.imports ?? {};
  if (importer !== undefined && map.scopes !== undefined) {
    let best: string | null = null;
    let bestLength = -1;
    for (const [scope, entries] of Object.entries(map.scopes)) {
      if (importer.startsWith(scope) && scope.length > bestLength) {
        const hit = lookupEntries(entries, source);
        if (hit !== null) {
          best = hit;
          bestLength = scope.length;
        }
      }
    }
    if (best !== null) return best;
  }
  const top = lookupEntries(imports, source);
  if (top !== null) return top;
  return null;
}

/**
 * Splits `name/rest` (or `@scope/name/rest`) into the bare package name and
 * the export subpath, or `null` when the source has no subpath segment.
 */
function splitSubpath(source: string): {
  readonly name: string;
  readonly rest: string;
} | null {
  const firstSlash = source.indexOf("/");
  const split =
    source.startsWith("@") && firstSlash !== -1
      ? source.indexOf("/", firstSlash + 1)
      : firstSlash;
  if (split === -1) return null;
  return { name: source.slice(0, split), rest: source.slice(split + 1) };
}

const EXPORT_CONDITIONS = ["browser", "module", "import", "default"] as const;

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const EXPORT_CONDITIONS_DEV = [
  "browser",
  "development",
  "module",
  "import",
  "default",
] as const;

/**
 * Resolves an export target for browser ESM: a string target wins as-is;
 * a condition object walks `browser` → (`development` when `preferDev`) →
 * `module` → `import` → `default`. Anything else (including `node`/`require`-
 * only shapes) stays unresolved.
 */
function exportTarget(raw: unknown, preferDev = false): string | null {
  if (typeof raw === "string") return raw;
  if (!isObjectRecord(raw)) {
    return null;
  }
  const conditions = preferDev ? EXPORT_CONDITIONS_DEV : EXPORT_CONDITIONS;
  for (const condition of conditions) {
    const hit = exportTarget(raw[condition], preferDev);
    if (hit !== null) return hit;
  }
  return null;
}

/**
 * Resolves `./rest` against a package `exports` table: exact keys first,
 * then longest trailing-`*` patterns. Returns the file path (a `./`-relative
 * target) or `null`.
 */
function resolveExportPath(
  exports: unknown,
  rest: string,
  preferDev = false,
): string | null {
  if (typeof exports === "string") return rest === "" ? exports : null;
  if (!isObjectRecord(exports)) {
    return null;
  }
  const key = `./${rest}`;
  const exact = exports[key];
  if (exact !== undefined) {
    const target = exportTarget(exact, preferDev);
    if (target !== null) return target;
  }
  let best: string | null = null;
  let bestLength = -1;
  for (const pattern of Object.keys(exports)) {
    if (!pattern.endsWith("/*")) continue;
    const prefix = pattern.slice(0, -1);
    if (key.startsWith(prefix) && prefix.length > bestLength) {
      const target = exportTarget(exports[pattern], preferDev);
      if (target === null || !target.includes("*")) continue;
      best = target.replace("*", key.slice(prefix.length));
      bestLength = prefix.length;
    }
  }
  return best;
}

/**
 * Resolves a package's `.` entry against its `exports` table for browser
 * ESM. Used when the provider trace diverges: the manifest still names a
 * loadable entry, and the bundler resolves the rest by file.
 */
export function resolvePackageEntry(
  exports: unknown,
  preferDev = false,
): string | null {
  if (typeof exports === "string") return exports;
  if (!isObjectRecord(exports)) {
    return null;
  }
  const target = exportTarget(exports["."], preferDev);
  return target !== null && target.startsWith("./") && !target.includes("../")
    ? target
    : null;
}

const ESM_WRAP_PREFIX = String.fromCharCode(0) + "vent-esm:";
const ESM_WRAP_SUFFIX = ".vent-esm.js";

const ESM_SYNTAX_PREFIX =
  /^\s*(?:import[\s({"]|export\s+(?:default|const|let|var|function|class|\{|\*))/;

function wrapEsmUrl(url: string): string {
  return `${ESM_WRAP_PREFIX}${url.slice(0, -".cjs".length)}${ESM_WRAP_SUFFIX}`;
}

function unwrapEsmId(id: string): string {
  return `${id.slice(ESM_WRAP_PREFIX.length, -ESM_WRAP_SUFFIX.length)}.cjs`;
}

export function createRegistryPlugin(
  map: ImportMap,
  fetcher: RegistryFetcher,
): RegistryPlugin {
  // Providers serve optimized ESM at original `.cjs` paths; rolldown parses
  // by extension and ignores load-result `moduleType`, so ESM-syntax `.cjs`
  // resolves to a virtual id with no `.cjs` skin. The sniff cache doubles
  // as the `load` bytes so the file is fetched once.
  const sniffed = new Map<string, { code: string; esm: boolean }>();
  const sniffing = new Map<
    string,
    Promise<{ code: string; esm: boolean } | null>
  >();
  // Provider CDNs occasionally answer 200-with-empty (observed on
  // ga.jspm.io `package.json`); one immediate retry turns the flake into a
  // hit, and a persistent failure still falls through to the loud path.
  const fetchText = async (url: string): Promise<string> => {
    try {
      const first = await fetcher.fetch(url);
      if (first !== "") return first;
    } catch {
      /* fall through to the retry */
    }
    return fetcher.fetch(url);
  };
  const sniff = (
    url: string,
  ): Promise<{ code: string; esm: boolean } | null> => {
    const hit = sniffed.get(url);
    if (hit !== undefined) return Promise.resolve(hit);
    const flying = sniffing.get(url);
    if (flying !== undefined) return flying;
    const run = (async (): Promise<{
      code: string;
      esm: boolean;
    } | null> => {
      try {
        const code = await fetchText(url);
        const entry = { code, esm: ESM_SYNTAX_PREFIX.test(code) };
        sniffed.set(url, entry);
        return entry;
      } catch {
        return null;
      } finally {
        sniffing.delete(url);
      }
    })();
    sniffing.set(url, run);
    return run;
  };
  const maybeWrap = async (url: string): Promise<string> => {
    if (!url.endsWith(".cjs")) return url;
    const found = await sniff(url);
    // ESM-syntax `.cjs` parses as JS under a virtual id; CJS-syntax `.cjs`
    // passes through for Rolldown's own CJS parse (named-export interop
    // included — a default-export rewrite would break
    // `import { named } from "./sync.cjs"`).
    if (found !== null && found.esm) return wrapEsmUrl(url);
    return url;
  };
  const realImporter = (importer: string | undefined): string | undefined =>
    importer !== undefined && importer.startsWith(ESM_WRAP_PREFIX)
      ? unwrapEsmId(importer)
      : importer;
  // Package manifests by root URL: `name/rest` off a non-esm.sh root resolves
  // through the package's `exports` table, since only esm.sh serves bare
  // subpaths server-side. `null` pins a failed fetch so one bad manifest
  // does not refetch per import.
  const manifests = new Map<string, unknown>();
  const manifesting = new Map<string, Promise<unknown>>();
  const fullManifests = new Map<string, unknown>();
  const manifestExports = (root: string): Promise<unknown> => {
    const hit = manifests.get(root);
    if (hit !== undefined) return Promise.resolve(hit);
    const flying = manifesting.get(root);
    if (flying !== undefined) return flying;
    const run = (async (): Promise<unknown> => {
      // Concurrent subpath resolutions share one manifest fetch: without
      // the in-flight join, a flaky loser pins `null` while the winner's
      // bytes are still arriving, and one import resolves wrong.
      // The cache holds the extracted `exports` table (or `null`), never
      // the full manifest: every reader wants the table.
      const parse = async (): Promise<unknown> => {
        try {
          return JSON.parse(await fetchText(`${root}/package.json`));
        } catch {
          return null;
        }
      };
      let parsed = await parse();
      if (parsed === null) parsed = await parse();
      const table = isObjectRecord(parsed) ? (parsed["exports"] ?? null) : null;
      manifests.set(root, table);
      // Full manifests serve require("pkg/package.json") version gates:
      // official plugins read name/version/dependencies/exports off them.
      fullManifests.set(root, parsed);
      manifesting.delete(root);
      return table;
    })();
    manifesting.set(root, run);
    return run;
  };
  const resolveId = async (
    source: string,
    importer: string | undefined,
  ): Promise<string | null> => {
    if (source.startsWith(ESM_WRAP_PREFIX)) return source;
    const from = realImporter(importer);
    if (isUrl(source))
      return maybeWrap(scopedLookup(map, source, from) ?? source);
    const mapped = scopedLookup(map, source, from);
    // Direct map hits can still be re-export stubs (`export * from "<bare>"`):
    // follow them to the backing pin (see subpathFallback), since the bare
    // import inside the stub resolves nowhere — not in the bundle realm,
    // and not under a dynamic `import()` in the single-thread fallback.
    if (mapped !== null) {
      const followed = await followReexportStub(mapped);
      return maybeWrap(followed ?? mapped);
    }
    const subpath = await subpathFallback(source, from);
    if (subpath !== null) return maybeWrap(subpath);
    // A relative climb through `node_modules/` (tarball workspaces never
    // ship it) addresses the registry in workspace clothing: retry its bare
    // remainder through the same map → subpath chain. Recursion
    // terminates: the remainder names no `node_modules/` segment.
    const climbed = mapNodeModulesClimb(source, from ?? "");
    if (climbed !== null) {
      const mappedClimb = scopedLookup(map, climbed, from);
      if (mappedClimb !== null) {
        const followed = await followReexportStub(mappedClimb);
        return maybeWrap(followed ?? mappedClimb);
      }
      const subClimb = await subpathFallback(climbed, from);
      if (subClimb !== null) return maybeWrap(subClimb);
    }
    // importer: joining a bare specifier (`vite` from `.../dist/esm/`)
    // fabricates a nonsense sibling URL that 404s instead of reporting
    // unresolved. Protocol-relative (`//host/...`) never joins.
    if (
      from !== undefined &&
      isUrl(from) &&
      (source.startsWith("./") ||
        source.startsWith("../") ||
        (source.startsWith("/") && !source.startsWith("//")))
    ) {
      // A `?dev` importer poisons relative joins: `new URL` keeps the
      // query on the base, so `./data/x.json` off
      // `.../pkg@1.0.0?dev/es2022/entry.js` resolves to
      // `.../pkg@1.0.0?devdata/x.json`. Strip the dev query first; the
      // joined child is a data/subpath file, never a runtime build.
      const base = from.replace(/[?&]dev(?=&|$)/, "").replace(/\?$/, "");
      const joined = new URL(source, base).href;
      return maybeWrap(scopedLookup(map, joined, from) ?? joined);
    }
    return null;
  };
  const reexportStubCache = new Map<string, Promise<string | null>>();
  const followReexportStub = (url: string): Promise<string | null> => {
    if (!url.endsWith(".mjs") && !url.endsWith(".js")) {
      return Promise.resolve(null);
    }
    const cached = reexportStubCache.get(url);
    if (cached !== undefined) return cached;
    const pending = (async (): Promise<string | null> => {
      try {
        const code = await fetchText(url);
        const stripped = code
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/[^\n]*/g, "")
          .trim();
        const nested =
          /^export\s*\*\s*from\s*["']([^"']+)["']\s*;?(?:\s*export\s*\{\s*default\s*\}\s*from\s*["']\1["']\s*;?)?$/.exec(
            stripped,
          );
        if (
          nested?.[1] === undefined ||
          nested[1].startsWith(".") ||
          nested[1].startsWith("/") ||
          nested[1].startsWith("#") ||
          isUrl(nested[1])
        ) {
          return null;
        }
        return await resolveId(nested[1], url);
      } catch {
        return null;
      }
    })();
    reexportStubCache.set(url, pending);
    return pending;
  };
  const findMappedPackage = (
    pkgName: string,
    from: string | undefined,
  ): string | null => {
    const scoped = scopedLookup(map, pkgName, from);
    if (scoped !== null) return scoped;
    if (map.scopes !== undefined) {
      for (const scope of Object.keys(map.scopes).sort()) {
        const entries = map.scopes[scope];
        if (entries === undefined) continue;
        const hit = lookupEntries(entries, pkgName);
        if (hit !== null) return hit;
      }
    }
    return null;
  };
  const subpathFallback = async (
    source: string,
    from: string | undefined,
  ): Promise<string | null> => {
    const split = splitSubpath(source);
    if (split === null) return null;
    const base = findMappedPackage(split.name, from);
    if (base === null) return null;
    const root = subpathRoot(base);
    if (root === null) return null;
    // The dev marker rides the mapped root's query (`?dev` for development
    // workspaces on esm.sh); subpaths inherit it so `react-dom/client`
    // resolves to the same development build as `react-dom` — a prod
    // subpath beside a dev root loads two React copies (invalid hook call).
    // A subpath carrying its own query (`?module` on esm.sh data imports)
    // keeps it instead: the dev marker would corrupt the path into
    // `?devfile.json`, and data files have no dev build anyway.
    const queryIndex = split.rest.indexOf("?");
    const restPath =
      queryIndex === -1 ? split.rest : split.rest.slice(0, queryIndex);
    const restQuery = queryIndex === -1 ? "" : split.rest.slice(queryIndex);
    const devSuffix =
      restQuery !== ""
        ? restQuery
        : base.includes("?dev") || base.includes("&dev")
          ? "?dev"
          : "";
    // Asset rest paths (`todomvc-app-css/index.css`) name provider-served
    // files, not JS entry points: `exports` tables rarely list them, and a
    // consult would misreport a real file as unresolvable. Append directly
    // for both `/*` and pinned roots — a 404 still surfaces at bundle load.
    if (ASSET_STUB_RE.test(restPath) || restPath.endsWith(".json")) {
      return `${root}/${restPath}${devSuffix}`;
    }
    // esm.sh `*` roots resolve subpaths server-side; every other root shape
    // consults the package `exports` table, falling back to a direct append
    // when the manifest is missing or silent.
    if (!root.includes("/*")) {
      const preferDev =
        base.includes("/dev.") ||
        base.includes("?dev") ||
        base.includes("&dev");
      const target = resolveExportPath(
        await manifestExports(root),
        restPath,
        preferDev,
      );
      if (
        target !== null &&
        target.startsWith("./") &&
        !target.includes("../")
      ) {
        const resolved = `${root}/${target.slice(2)}${devSuffix}`;
        // Re-export stubs name their backing package bare
        // (`export*from"@vue/compiler-sfc"`): resolve through the full map
        // (scopes included — the backing pin usually lives in a provider
        // scope) instead of serving the stub. Recursion terminates: the
        // backing pin is a concrete URL, never another stub.
        const backing = await followReexportStub(resolved);
        return backing ?? resolved;
      }
    }
    return `${root}/${restPath}${devSuffix}`;
  };
  return {
    name: "vent-registry",
    resolveId,
    load: async (id: string): Promise<string | null> => {
      if (id.startsWith(ESM_WRAP_PREFIX)) {
        const url = unwrapEsmId(id);
        const hit = sniffed.get(url);
        if (hit !== undefined) return hit.code;
        return await fetcher.fetch(url);
      }
      if (!isUrl(id)) return null;
      return await fetcher.fetch(id);
    },
    // Full `package.json` for a mapped package root: serves
    // `require("pkg/package.json")` version gates in official plugins.
    // Warms through the same shared manifest fetch as `resolveId`.
    manifest: async (name: string): Promise<unknown> => {
      const base = lookupEntries(map.imports ?? {}, name);
      if (base === null) return null;
      const root = subpathRoot(base);
      if (root === null) return null;
      await manifestExports(root);
      return fullManifests.get(root) ?? null;
    },
  };
}
