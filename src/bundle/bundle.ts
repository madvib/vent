// packages/vent/src/bundle/bundle.ts — the browser bundling pipeline.
//
// One bundler: `@rolldown/browser`. User and framework plugins are standard
// Rolldown `Plugin` objects passed straight into `rolldown({ plugins })` —
// no shadow `WorkspacePlugin` type, no separate `dispatchFiles` pre-pass.
// Plugin order: framework/user → env → compatibility → registry → VFS.

import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import { createRegistryPlugin } from "../resolve/mod.ts";
import type { ImportMap } from "../resolve/mod.ts";
import type {
  CompatSeam,
  Diagnostic,
  PackageProbeResult,
} from "./compatibility.ts";
import { classifySpecifier } from "./compatibility.ts";
import { artifactKeyForEntry, artifactKeyForFile } from "../sw/paths.ts";
import type { BundleEnv } from "./env_plugin.ts";
import {
  createEnvPlugin,
  createHotRewritePlugin,
  inlineEnv,
} from "./env_plugin.ts";
import { prepareVitePlugins, type HotUpdateHook } from "./vite_compat.ts";
import type { VentConfig } from "./vent_config.ts";
import { normalizeVentConfig } from "./vent_config.ts";
import {
  VIRTUAL_NODE_FS_ID,
  VIRTUAL_NODE_FS_PROMISES_ID,
  renderVirtualNodeFsModule,
  renderVirtualNodeFsPromisesModule,
  resolveVirtualNodeFs,
} from "./node_vfs.ts";
import { NODE_PROCESS_URL, renderNodeProcessShim } from "./node_process.ts";
import {
  collectImportSpecifiers,
  compileWorkspaceModules,
  inlineModuleClosure,
  type LinkedModuleGraph,
} from "./single_thread.ts";
import { isSfcPath } from "./probe.ts";
import {
  assetStub,
  base64Encode,
  cssStyleInjectionModule,
  isModulePath,
  scopeWorkspaceCss,
} from "./assets.ts";
import { detectHmrBoundaries, type HmrBoundaries } from "./hmr.ts";

type RolldownFn = (typeof import("@rolldown/browser"))["rolldown"];
let rolldownLoaded: Promise<RolldownFn> | null = null;
let bundlerHasLoaded = false;

export function isBundlerLoaded(): boolean {
  return bundlerHasLoaded;
}

async function loadRolldown(): Promise<RolldownFn> {
  if (rolldownLoaded === null) {
    rolldownLoaded = import("@rolldown/browser").then((mod) => {
      bundlerHasLoaded = true;
      return mod.rolldown;
    });
  }
  return rolldownLoaded;
}

declare global {
  var __ventConfigReadSet: Set<string> | undefined;
  var __ventLastSnapshot: Map<string, string> | undefined;
}

function fieldOf(value: unknown, key: string | symbol): unknown {
  if (typeof value !== "object" && typeof value !== "function")
    return undefined;
  if (value === null) return undefined;
  let current: unknown = value;
  while (
    typeof current === "function" ||
    (typeof current === "object" && current !== null)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (typeof descriptor.get === "function")
        return descriptor.get.call(value);
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

interface GeneratedChunk {
  readonly type: string;
  readonly code?: string;
}

interface BundleHandle {
  readonly generate: (
    opts: unknown,
  ) => Promise<{ readonly output: ReadonlyArray<GeneratedChunk> }>;
  readonly close: () => Promise<void>;
}

function isBundleHandle(value: unknown): value is BundleHandle {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof fieldOf(value, "generate") === "function" &&
    typeof fieldOf(value, "close") === "function"
  );
}

// Rolldown runs in a WASI worker; its rejections cross the emnapi boundary
// which normalizes non-Error values to "Worker sent an unknown error".
// Unwrap nested `.error`/`.message` carriers and name the phase so the
// diagnostic says what failed instead of parroting the transport.
export function workerErrorMessage(error: unknown, phase: string): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current instanceof Error && current.message !== "") {
      return `${phase}: ${current.message}`;
    }
    if (typeof current === "object" && current !== null) {
      if ("error" in current) {
        const nested: unknown = fieldOf(current, "error");
        if (nested !== undefined && nested !== current) {
          current = nested;
          continue;
        }
      }
      if ("message" in current) {
        const message: unknown = fieldOf(current, "message");
        if (typeof message === "string" && message !== "") {
          return `${phase}: ${message}`;
        }
      }
    }
    break;
  }
  if (typeof current === "string" && current !== "") {
    return `${phase}: ${current}`;
  }
  return `${phase}: bundler worker fault (no diagnostic from the worker)`;
}

export type BundlerMode = "off" | "lazy" | "eager";

/**
 * Hooks the lite engine cannot serve. Lite runs `transform` only; a plugin
 * carrying any of these refuses loud at bundle time (plugin + hook named)
 * instead of silently dropping behavior the author depends on.
 */
const LITE_UNSERVED_HOOKS: ReadonlyArray<string> = [
  "resolveId",
  "load",
  "renderChunk",
  "generateBundle",
  "banner",
  "footer",
];

function liteRefusals(
  plugins: ReadonlyArray<RolldownPlugin>,
): Array<{ readonly plugin: string; readonly hook: string }> {
  const out: Array<{ readonly plugin: string; readonly hook: string }> = [];
  for (const plugin of plugins) {
    const name =
      typeof plugin.name === "string" && plugin.name !== ""
        ? plugin.name
        : "unknown-plugin";
    for (const hook of LITE_UNSERVED_HOOKS) {
      const handler: unknown = fieldOf(plugin, hook);
      if (
        typeof handler === "function" ||
        (typeof handler === "object" &&
          handler !== null &&
          typeof fieldOf(handler, "handler") === "function")
      ) {
        out.push({ plugin: name, hook });
      }
    }
  }
  return out;
}

/**
 * Which bundler executes a workspace build. Orthogonal to `BundlerMode`
 * (whether to bundle at all): `"rolldown"` is the WASM engine (needs
 * isolation, runs every plugin hook, stalls on wide fan-in); `"lite"` is
 * the single-thread linker (runs anywhere, `transform` hooks only, sails
 * through wide graphs); `"auto"` picks rolldown when isolated, lite
 * otherwise. Explicit everywhere it crosses a boundary; never inferred
 * from headers deep inside the build.
 */
export type BundleEngine = "rolldown" | "lite" | "auto";

/** The engine that executed a build: `auto` always resolves to one arm. */
export type ResolvedEngine = "rolldown" | "lite";

export function resolveEngine(
  engine: BundleEngine,
  crossOriginIsolated: boolean | undefined,
): ResolvedEngine {
  if (engine === "lite") return "lite";
  if (engine === "rolldown") {
    if (crossOriginIsolated === false) {
      throw new Error(
        "engine rolldown needs a cross-origin isolated page; use engine lite or isolate the host",
      );
    }
    return "rolldown";
  }
  return crossOriginIsolated === false ? "lite" : "rolldown";
}

export function workspaceNeedsBundler(
  files: Readonly<Record<string, string>>,
  mode: BundlerMode = "lazy",
): boolean {
  if (mode === "off") return false;
  if (mode === "eager") return true;
  if (
    files["vent.config.ts"] !== undefined ||
    files["vent.config.js"] !== undefined ||
    files["vite.config.ts"] !== undefined ||
    files["vite.config.js"] !== undefined
  ) {
    return true;
  }
  for (const [path, text] of Object.entries(files)) {
    if (
      path.endsWith(".ts") ||
      path.endsWith(".tsx") ||
      path.endsWith(".jsx") ||
      isSfcPath(path) ||
      path.endsWith(".wasm") ||
      path.endsWith(".css")
    ) {
      return true;
    }
    // A relative ESM import only resolves after bundling links it: native
    // mode copies the entry verbatim, so `./sibling.js` 404s under the
    // child's blob URL. Any such edge forces the bundler. So does any
    // `import.meta.hot.accept(` boundary: native mode never rewrites the
    // literal, and the update client needs module artifacts to hot-apply.
    if (
      (path.endsWith(".js") || path.endsWith(".mjs")) &&
      (/(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']\.[./][^"']*["']/.test(
        text,
      ) ||
        text.includes("import.meta.hot.accept("))
    ) {
      return true;
    }
  }
  return false;
}
export interface BundleTimings {
  readonly entryMs: number;
  readonly hmrMs: number;
  readonly totalMs: number;
}

export interface BundleWorkspaceInput {
  readonly entries: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  readonly blobs?: Readonly<Record<string, Uint8Array>>;
  readonly map: ImportMap;
  readonly external?: ReadonlyArray<string>;
  readonly plugins?: ReadonlyArray<RolldownPlugin>;
  readonly fetch: (url: string) => Promise<string>;
  readonly env: BundleEnv;
  /**
   * `"off"` skips the HMR artifact compile. A host that remounts the preview
   * on every rebuild (memory storage) has no consumer for the artifacts, and
   * that compile is a second full pass over the module graph.
   */
  readonly hmr?: "artifacts" | "off";
  /** Which engine executes the build; defaults to `"auto"`. */
  readonly engine?: BundleEngine;
  /**
   * Host-provided modules, keyed by bare specifier. Entries resolve before
   * workspace files and the registry, and never reach the network.
   */
  readonly virtualModules?: Readonly<Record<string, string>>;
}

export interface BundleWorkspaceOutput {
  readonly artifacts: Readonly<Record<string, string>>;
  readonly hmrArtifacts: Readonly<Record<string, string>>;
  readonly hmrBoundaries: HmrBoundaries;
  readonly unresolved: ReadonlyArray<string>;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  readonly timings: BundleTimings;
  readonly engine: ResolvedEngine;
}

/**
 * Scopes workspace stylesheet selectors to the app mount container so a
 * workspace `body` selector keeps painting `<body>` standalone while only
 * styling `#app` or the preview host when a host shell is mounted.
 */
export { scopeWorkspaceCss };

function resolveRelative(
  source: string,
  importer: string | undefined,
): string | null {
  if (!source.startsWith(".")) return null;
  const base = (importer ?? "").split("/");
  base.pop();
  for (const part of source.split("/")) {
    if (part === "." || part === "") continue;
    else if (part === "..") base.pop();
    else base.push(part);
  }
  return base.join("/");
}

function pickStub(
  files: Readonly<Record<string, string>>,
  candidate: string,
): string | null {
  if (Object.hasOwn(files, candidate)) return candidate;
  for (const ext of [".ts", ".tsx", ".js", ".jsx"]) {
    const tried = `${candidate}${ext}`;
    if (Object.hasOwn(files, tried)) return tried;
  }
  // Directory import (`./router` → `./router/index.js`): bundler
  // convention, and the workspace has no filesystem to probe.
  for (const ext of [".ts", ".tsx", ".js", ".jsx"]) {
    const tried = `${candidate}/index${ext}`;
    if (Object.hasOwn(files, tried)) return tried;
  }
  return null;
}

/** Browser globals `@rolldown/browser` and `@babel/core` expect to exist. */
function ensureBrowserGlobals(mode: "development" | "production"): void {
  if (fieldOf(globalThis, "process") === undefined) {
    Object.defineProperty(globalThis, "process", {
      value: {
        env: { NODE_ENV: mode },
        platform: "browser",
        cwd: (): string => "/",
        // Present but nodeless: compiler internals probe `process.versions.pnp`
        // (absent here, correctly), while a `node` version would flip
        // `@rolldown/browser`'s NAPI runtime into Node threading (`worker.once`
        // on a Web Worker) instead of browser threading.
        versions: {},
        argv: [],
        // debug's node build (bundled in @vitejs/plugin-vue) reads
        // process.stderr.fd at namespace creation; stdio handles exist with
        // inert fds (no TTY, no writes).
        stdin: { fd: 0 },
        stdout: { fd: 1 },
        stderr: { fd: 2 },
      },
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
}

/**
 * Loads a registry module, falling back to esm.sh's `?module` export-wrap
 * when a `.json` data file 404s at its traced path: some builds address
 * data relatively while esm.sh serves it wrapped (`export default ...`).
 * The wrapped bytes are JavaScript, so they ride `moduleType: "js"`.
 * (ESM-syntax `.cjs` is wrapped to a virtual id at resolve time in
 * `createRegistryPlugin`: load-result `moduleType` does not override
 * extension-based parsing in `@rolldown/browser`.)
 */
async function registryLoad(
  load: (id: string) => Promise<string | null>,
  fetch: (url: string) => Promise<string>,
  id: string,
): Promise<
  string | { readonly code: string; readonly moduleType: "js" } | null
> {
  try {
    return await load(id);
  } catch (error) {
    if (!id.endsWith(".json")) throw error;
    const wrapped = await fetch(`${id}?module`);
    return { code: wrapped, moduleType: "js" };
  }
}

/**
 * Bundles workspace entries against workspace files and the registry map.
 * Returns artifacts keyed by `artifactKeyForEntry` (`dist/<name>.js`), the
 * bare specifiers nothing claimed (the resolution's discovery reads them),
 * and diagnostics.
 */
export async function bundleWorkspace(
  input: BundleWorkspaceInput,
): Promise<BundleWorkspaceOutput> {
  ensureBrowserGlobals(input.env.mode);
  const workspaceStart = performance.now();
  const diagnostics: Array<Diagnostic> = [];
  const { files, blobs, map } = input;
  const artifacts: Record<string, string> = {};
  const unresolved: Array<string> = [];

  const registry = createRegistryPlugin(map, { fetch: input.fetch });
  const userPlugins = input.plugins ?? [];
  const external = new Set(input.external ?? []);
  const isolated =
    typeof globalThis.crossOriginIsolated === "boolean"
      ? globalThis.crossOriginIsolated
      : undefined;
  let engine: ResolvedEngine;
  try {
    engine = resolveEngine(input.engine ?? "auto", isolated);
  } catch (error) {
    diagnostics.push({
      path: "src/main.ts",
      severity: "error",
      code: "bundle-error",
      message: error instanceof Error ? error.message : String(error),
      remediation:
        "Isolate the host page (COOP/COEP headers) or choose engine lite.",
    });
    return {
      artifacts,
      hmrArtifacts: {},
      hmrBoundaries: {},
      unresolved,
      diagnostics,
      timings: { entryMs: 0, hmrMs: 0, totalMs: 0 },
      engine: "rolldown",
    };
  }
  // `@rolldown/browser`'s WASI worker pool can deadlock inside `generate()` on
  // repeated rebuilds of wide multi-file graphs. When `engine` is `"auto"` and
  // no plugin requires Rolldown-only hooks, route wide graphs to the
  // single-threaded `lite` (Sucrase) engine, which has zero WASI workers.
  if (
    (input.engine ?? "auto") === "auto" &&
    engine === "rolldown" &&
    Object.keys(files).length >= 12 &&
    liteRefusals(userPlugins).length === 0
  ) {
    engine = "lite";
  }
  // Shared by the entry loop and the HMR artifact step (identical inputs).
  // Host-injected modules join the embedded table: the linker (lite) and
  // the compatibility plugin (rolldown) both read this one merged record,
  // so one input serves every engine path. The host table never reaches
  // the network — resolution short-circuits before registry lookup.
  const embeddedModules: Readonly<Record<string, string>> = {
    ...readEmbeddedModules(files),
    ...input.virtualModules,
  };
  const mergedMap = mergeCustomImportMap(map, files);
  // The single-threaded module map, compiled at most once per call: the
  // non-isolated entry loop serves entries from it by lookup, and the HMR
  // step sniffs boundaries and serves artifacts from the same map. One
  // compile, two consumers — never two compiles. Diagnostics buffer into
  // the shared collectors: the entry loop replays them on failure (its
  // contract reports entry errors), while the HMR step reads the map only
  // (its contract stays best-effort — HMR failures never fail the build).
  let sharedModules: LinkedModuleGraph | null = null;
  let sharedFailed = false;
  let sharedReplayed = false;
  const sharedDiagnostics: Array<Diagnostic> = [];
  const sharedUnresolved: Array<string> = [];
  let sharedRefused = false;
  const entryNames = Object.keys(input.entries).sort();
  const sharedEntry = input.entries[entryNames[0] ?? ""] ?? "src/main.ts";
  const ensureSharedModules = async (): Promise<LinkedModuleGraph | null> => {
    if (sharedModules !== null || sharedFailed) return sharedModules;
    try {
      sharedModules = await compileWorkspaceModules({
        entry: sharedEntry,
        files,
        userPlugins,
        envTransform: (srcCode, id) =>
          inlineEnv(id, srcCode, input.env, diagnostics),
        resolveRegistryId: (source, importer) =>
          resolveWithCustomMap(mergedMap, registry, source, importer),
        scopeCss: scopeWorkspaceCss,
        resolveRelative,
        pickStub,
        base64Encode,
        mode: input.env.mode,
        diagnostics: sharedDiagnostics,
        jobUnresolved: sharedUnresolved,
        onRefused: () => {
          sharedRefused = true;
        },
        virtualModules: embeddedModules,
      });
    } catch {
      sharedFailed = true;
    }
    return sharedModules;
  };
  // Replay buffered entry-loop diagnostics exactly once (the compile ran
  // once; every single-threaded entry shares its outcome).
  const replayShared = (
    jobUnresolved: Array<string>,
    markRefused: () => void,
  ): void => {
    if (sharedReplayed) return;
    sharedReplayed = true;
    if (sharedRefused) markRefused();
    for (const diagnostic of sharedDiagnostics) diagnostics.push(diagnostic);
    for (const spec of sharedUnresolved) {
      if (!jobUnresolved.includes(spec)) jobUnresolved.push(spec);
    }
  };

  const entryStart = performance.now();
  for (const name of Object.keys(input.entries).sort()) {
    const entry = input.entries[name];
    if (entry === undefined) continue;
    const jobUnresolved: Array<string> = [];
    const noteUnresolved = (warning: {
      code?: unknown;
      exporter?: unknown;
    }): void => {
      if (warning.code !== "UNRESOLVED_IMPORT") return;
      if (typeof warning.exporter !== "string") return;
      const spec = warning.exporter;
      if (
        spec.startsWith("./") ||
        spec.startsWith("../") ||
        spec.startsWith("/")
      )
        return;
      if (spec.includes("://")) return;
      if (!jobUnresolved.includes(spec)) jobUnresolved.push(spec);
    };
    let refusedInJob = false;
    if (engine === "lite") {
      for (const { plugin, hook } of liteRefusals(userPlugins)) {
        diagnostics.push({
          path: entry,
          severity: "error",
          code: "unsupported-server-plugin",
          message: `${plugin} carries a ${hook} hook the lite engine cannot serve.`,
          remediation:
            "Choose engine rolldown for resolveId/load hooks, or move the logic into transform.",
        });
        refusedInJob = true;
      }
      if (refusedInJob) continue;
      try {
        bundlerHasLoaded = true;
        const graph = await ensureSharedModules();
        replayShared(jobUnresolved, () => {
          refusedInJob = true;
        });
        if (graph === null) {
          throw new Error(`missing entry module: ${entry}`);
        }
        const code = graph.modules[entry];
        if (code === undefined) {
          throw new Error(`missing entry module: ${entry}`);
        }
        // Opaque-origin sandbox iframes execute the entry from a `blob:` URL
        // without a Service Worker, so inline the acyclic module closure into
        // the entry artifact (falling back to `/dist/_mod/*` refs on cycles).
        let entryCode = code;
        try {
          entryCode = inlineModuleClosure(graph, entry, base64Encode);
        } catch {
          // Import cycle: keep `/dist/_mod/*` references for SW-served frames.
        }
        artifacts[artifactKeyForEntry(name)] = entryCode;
        // The entry references its siblings by served URL: emit the full
        // module closure under `_mod/` keys (same record shape as rolldown
        // split chunks), including the entry itself — a cycle member may
        // name the entry's own `_mod/` URL. The SW serves them; the
        // worker-controlled preview child imports them.
        for (const [modulePath, moduleCode] of Object.entries(graph.modules)) {
          const url = graph.urls[modulePath];
          if (url === undefined || !url.startsWith("/dist/")) continue;
          artifacts[artifactKeyForFile(url.slice("/dist/".length))] =
            moduleCode;
        }
        for (const spec of jobUnresolved) {
          if (!unresolved.includes(spec)) unresolved.push(spec);
        }
      } catch (error) {
        if (!refusedInJob) {
          diagnostics.push({
            path: entry,
            severity: "error",
            code: "bundle-error",
            message: workerErrorMessage(error, `single-thread bundle ${entry}`),
          });
        }
      }
      continue;
    }
    try {
      const rolldown = await loadRolldown();
      const bundleObj = await rolldown({
        input: entry,
        cwd: "/",
        transform: { target: "es2022", jsx: { runtime: "automatic" } },
        external: (source: string): boolean => external.has(source),
        onwarn: noteUnresolved,
        plugins: [
          ...userPlugins,
          createEnvPlugin(input.env, diagnostics),
          createHotRewritePlugin(),
          {
            name: "vent:compatibility",
            resolveId(
              source: string,
              importer: string | undefined,
            ): string | null {
              const embedded = embeddedModules[source];
              if (embedded !== undefined) return virtualEmbedModule(source);
              const custom = mergedMap.imports[source];
              if (custom !== undefined) return custom;
              const vfsId = resolveVirtualNodeFs(source);
              if (vfsId !== null) return vfsId;
              const verdict = classifySpecifier(source, importer ?? entry);
              if (verdict.kind === "polyfill") return verdict.url;
              if (verdict.kind === "refused") {
                refusedInJob = true;
                diagnostics.push(verdict.diagnostic);
                throw new Error(verdict.diagnostic.message);
              }
              return null;
            },
          },
          {
            name: "vent-registry",
            resolveId: (
              source: string,
              importer: string | undefined,
            ): string | null | Promise<string | null> => {
              if (
                (source.startsWith("./") || source.startsWith("../")) &&
                (importer === undefined || !importer.includes("://"))
              ) {
                return null;
              }
              return registry.resolveId(source, importer);
            },
            load: (
              id: string,
            ):
              | string
              | { readonly code: string; readonly moduleType: "js" }
              | null
              | Promise<
                  | string
                  | { readonly code: string; readonly moduleType: "js" }
                  | null
                > => {
              if (!id.includes("://") && !id.startsWith("\0")) {
                return null;
              }
              return registryLoad(
                (rid) => registry.load(rid),
                input.fetch,
                id,
              ).then((code) => {
                if (code === null) return null;
                // Registry stylesheets (`pkg/index.css`) compile to the same
                // injection module workspace CSS uses: raw CSS text is not a
                // module, and the browser MIME-rejects it as one. Strip any
                // query before the extension test (`?dev` rides along).
                const text = typeof code === "string" ? code : code.code;
                const path = id.split("?")[0] ?? id;
                if (!path.endsWith(".css")) return code;
                return cssStyleInjectionModule(id, scopeWorkspaceCss(text));
              });
            },
          },
          {
            name: "vent:vfs",
            resolveId(
              source: string,
              importer: string | undefined,
            ): string | null {
              // `?raw`/`?url` suffixes address the file beneath: strip before
              // the OPFS lookup, keep the query on the module id so `load`
              // returns raw text or a data URL instead of executable code.
              // The query wins over a literal `?` in a filename by design.
              const queryIndex = source.indexOf("?");
              const query =
                queryIndex === -1 ? "" : source.slice(queryIndex + 1);
              const bare =
                queryIndex === -1 ? source : source.slice(0, queryIndex);
              if (query !== "" && query !== "raw" && query !== "url") {
                return null;
              }
              const suffixed = (path: string): string =>
                query === "" ? path : `${path}?${query}`;
              if (Object.hasOwn(files, bare)) {
                // Rolldown refuses to bundle `.css` module ids outright, so
                // stylesheets ride extensionless virtual ids carrying plain
                // JS injection code the bundler accepts.
                if (bare.endsWith(".css") && query === "") {
                  return `\0vent-css:${bare.slice(0, -".css".length)}`;
                }
                return suffixed(bare);
              }
              const rel = resolveRelative(bare, importer);
              if (rel !== null) {
                const found = pickStub(files, rel);
                if (found === null) return null;
                if (found.endsWith(".css") && query === "") {
                  return `\0vent-css:${found.slice(0, -".css".length)}`;
                }
                return suffixed(found);
              }
              if (
                !bare.startsWith(".") &&
                !bare.startsWith("/") &&
                !bare.includes(":")
              ) {
                if (!jobUnresolved.includes(source)) jobUnresolved.push(source);
              }
              return null;
            },
            load(moduleId: string): string | null {
              if (moduleId.startsWith(VIRTUAL_EMBED_PREFIX)) {
                return (
                  embeddedModules[
                    moduleId.slice(VIRTUAL_EMBED_PREFIX.length)
                  ] ?? null
                );
              }
              if (moduleId === VIRTUAL_NODE_FS_ID) {
                return renderVirtualNodeFsModule(files, {
                  configContext: false,
                });
              }
              if (moduleId === VIRTUAL_NODE_FS_PROMISES_ID) {
                return renderVirtualNodeFsPromisesModule();
              }
              if (moduleId === NODE_PROCESS_URL) {
                return renderNodeProcessShim(input.env.mode);
              }
              // A stylesheet imported from a module injects its CSS text into
              // the document so class names take effect at runtime.
              if (moduleId.startsWith("\0vent-css:")) {
                const path = `${moduleId.slice("\0vent-css:".length)}.css`;
                const css = files[path];
                if (css === undefined) return null;
                const idJson = JSON.stringify(path);
                const cssJson = JSON.stringify(scopeWorkspaceCss(css));
                return `if (typeof document !== "undefined") {\n  let el = document.querySelector("style[data-vent-css=" + JSON.stringify(${idJson}) + "]");\n  if (!el) {\n    el = document.createElement("style");\n    el.setAttribute("data-vent-css", ${idJson});\n    document.head.appendChild(el);\n  }\n  el.textContent = ${cssJson};\n}\nexport default ${cssJson};\n`;
              }
              // `?raw` exports the file text as the default export; `?url`
              // exports a data URL without executing the bytes.
              const queryIndex = moduleId.indexOf("?");
              if (queryIndex !== -1) {
                const query = moduleId.slice(queryIndex + 1);
                const path = moduleId.slice(0, queryIndex);
                if (query === "raw") {
                  const text = files[path];
                  if (text === undefined) return null;
                  return `export default ${JSON.stringify(text)};\n`;
                }
                if (query === "url") {
                  const direct = files[path];
                  if (direct === undefined && blobs?.[path] === undefined) {
                    return null;
                  }
                  return assetStub(path, direct ?? "", blobs?.[path]);
                }
                return null;
              }
              // A `.wasm` module exports bytes the app instantiates: binary
              // bytes ride `blobs`, text-encoded bytes fall back to `files`.
              if (moduleId.endsWith(".wasm")) {
                const bytes =
                  blobs?.[moduleId] ??
                  (files[moduleId] === undefined
                    ? undefined
                    : new TextEncoder().encode(files[moduleId]));
                if (bytes === undefined) return null;
                return `export default "data:application/wasm;base64,${base64Encode(bytes)}";\n`;
              }
              const direct = files[moduleId];
              if (direct !== undefined) {
                if (isModulePath(moduleId)) return direct;
                return assetStub(moduleId, direct, blobs?.[moduleId]);
              }
              if (!moduleId.endsWith(".js")) return null;
              const orig = moduleId.slice(0, -3);
              const found = files[orig];
              if (found === undefined) return null;
              if (isModulePath(orig)) return found;
              return assetStub(orig, found, blobs?.[orig]);
            },
          },
        ],
      });
      try {
        // The page executes the entry from a Blob URL, which has no base to
        // resolve split-chunk specifiers against (the SW serves `/dist/*`
        // but the import runs from `blob:`). Inline dynamic imports so lazy
        // routes execute in the same module graph; the SW still serves every
        // `/dist/*` artifact for direct loads.
        const out = await bundleObj.generate({
          format: "esm",
          codeSplitting: false,
        });
        let emitted = 0;
        let sawEntry = false;
        for (const item of out.output) {
          if (item.type !== "chunk") continue;
          if (typeof item.code !== "string" || item.code === "") continue;
          // The page executes the entry from a Blob URL, so dynamic imports
          // inline into the entry (no base to resolve split chunks against);
          // the entry keeps the stable key the page, SW, and boot mount read.
          if (item.isEntry === true && sawEntry === false) {
            artifacts[artifactKeyForEntry(name)] = item.code;
            sawEntry = true;
          } else {
            artifacts[artifactKeyForFile(item.fileName)] = item.code;
          }
          emitted += 1;
        }
        if (emitted === 0) {
          diagnostics.push({
            path: entry,
            severity: "error",
            code: "bundle-error",
            message: `${entry}: rolldown emitted no chunk`,
          });
        } else {
          for (const spec of jobUnresolved) {
            if (!unresolved.includes(spec)) unresolved.push(spec);
          }
        }
      } finally {
        await bundleObj.close();
      }
    } catch (error) {
      if (!refusedInJob) {
        diagnostics.push({
          path: entry,
          severity: "error",
          code: "bundle-error",
          message: workerErrorMessage(error, `rolldown bundle ${entry}`),
        });
      }
    }
  }
  const entryMs = performance.now() - entryStart;
  // HMR module artifacts + boundary table: the single-threaded compiler
  // runs per module regardless of engine path (its reference-linked output
  // is already module-granular; the Rolldown worker emits only the entry
  // bundle). Failures here never fail the build — HMR degrades to the
  // remount fallback the update client already implements.
  // The shared compile runs only when a boundary can exist: source files
  // with an `accept` literal, or framework modules whose accepts are
  // codegen'd (`.jsx`/`.tsx` Refresh footers, `.vue`/`.svelte` SFC blocks,
  // `plugin.transform` appends). A boundary-free workspace (plain
  // `.ts`/`.js` chains, no HMR plugins) skips the compile outright — the
  // empty-gate stands without paying for a map nobody sniffs. When the
  // compile runs, boundaries union source + compiled and artifacts emit
  // on the non-empty union.
  const buildHmrArtifacts = async (): Promise<{
    readonly hmrArtifacts: Readonly<Record<string, string>>;
    readonly hmrBoundaries: HmrBoundaries;
  }> => {
    const hmrArtifacts: Record<string, string> = {};
    let hmrBoundaries: HmrBoundaries = {};
    try {
      const sourceBoundaries = detectHmrBoundaries(files);
      const mayCodegenAccept =
        userPlugins.length > 0 ||
        Object.keys(files).some(
          (path) =>
            path.endsWith(".jsx") || path.endsWith(".tsx") || isSfcPath(path),
        );
      if (Object.keys(sourceBoundaries).length === 0 && !mayCodegenAccept) {
        return { hmrArtifacts, hmrBoundaries };
      }
      const graph = await ensureSharedModules();
      // Best-effort preserved: a failed shared compile yields no HMR table,
      // never an entry failure (the entry loop already reported its own).
      const modules: Readonly<Record<string, string>> = graph?.modules ?? {};
      const sniffable: Record<string, string> = {};
      for (const [modulePath, code] of Object.entries(modules)) {
        sniffable[modulePath] = code
          .split("import_meta_hot.accept(")
          .join("import.meta.hot.accept(");
      }
      hmrBoundaries = {
        ...sourceBoundaries,
        ...detectHmrBoundaries(sniffable),
      };
      // Plugin-injected runtime imports (`/@react-refresh`,
      // `svelte/internal/hmr`) exist only in post-transform code: collect
      // bare specifiers the transform added (absent from pre-bundle source)
      // and resolve each through the registry path. Unresolvable ones join
      // `unresolved` (existing diagnostic channel), never throw. Virtual
      // modules already resolve inside `compileWorkspaceModules` (the
      // linker rewrites them to data URLs before this map exists), so this
      // step covers only registry-shape runtimes the linker left bare.
      const sourceSpecs = new Set<string>();
      for (const text of Object.values(files)) {
        for (const spec of collectImportSpecifiers(text)) sourceSpecs.add(spec);
      }
      const injectedSpecs = new Set<string>();
      for (const code of Object.values(modules)) {
        for (const spec of collectImportSpecifiers(code)) {
          if (
            !sourceSpecs.has(spec) &&
            !spec.startsWith("./") &&
            !spec.startsWith("../") &&
            !spec.startsWith("/") &&
            !spec.startsWith("data:") &&
            !spec.includes("://")
          ) {
            injectedSpecs.add(spec);
          }
        }
      }
      for (const spec of [...injectedSpecs].sort()) {
        if (embeddedModules[spec] !== undefined) continue;
        const verdict = classifySpecifier(spec, "src/main.ts");
        if (verdict.kind !== "allowed") continue;
        try {
          const resolved = await resolveWithCustomMap(
            mergedMap,
            registry,
            spec,
            undefined,
          );
          if (resolved === null && !unresolved.includes(spec)) {
            unresolved.push(spec);
          }
        } catch {
          if (!unresolved.includes(spec)) unresolved.push(spec);
        }
      }
      if (Object.keys(hmrBoundaries).length > 0 && graph !== null) {
        // `_hmr/` artifacts are self-contained (closure inlined as data
        // URLs): the update client imports them as data URLs in an
        // uncontrolled child, where no `/dist/*` fetch can resolve. Inline
        // is exponential in branching depth, so the namespace carries a
        // byte budget — past it the build keeps the entry and drops
        // hot-apply (empty table verdicts full-reload, the designed
        // fallback). Cycles have no finite inline form and abandon alike.
        const HMR_INLINE_BUDGET = 8_000_000;
        let inlineBytes = 0;
        const inlined: Record<string, string> = {};
        try {
          for (const modulePath of Object.keys(modules).sort()) {
            const code = inlineModuleClosure(graph, modulePath, base64Encode);
            inlineBytes += code.length;
            if (inlineBytes > HMR_INLINE_BUDGET) throw new Error("budget");
            inlined[`dist/_hmr/${modulePath}.js`] = code;
          }
        } catch {
          hmrBoundaries = {};
          return { hmrArtifacts, hmrBoundaries };
        }
        for (const [key, code] of Object.entries(inlined)) {
          hmrArtifacts[key] = code;
        }
      }
    } catch {
      /* HMR artifacts are best-effort; the entry bundle stands alone */
    }

    return { hmrArtifacts, hmrBoundaries };
  };
  let hmrArtifacts: Readonly<Record<string, string>> = {};
  let hmrBoundaries: HmrBoundaries = {};
  let hmrMs = 0;
  // A memory host remounts the preview on every rebuild (`tryHotApply`
  // returns false without worker-resident bytes), so those artifacts have no
  // consumer: `hmr: "off"` skips the second full compile outright.
  if (input.hmr !== "off") {
    const hmrStart = performance.now();
    const built = await buildHmrArtifacts();
    hmrArtifacts = built.hmrArtifacts;
    hmrBoundaries = built.hmrBoundaries;
    hmrMs = performance.now() - hmrStart;
  }
  return {
    artifacts,
    hmrArtifacts,
    hmrBoundaries,
    unresolved,
    diagnostics,
    timings: {
      entryMs,
      hmrMs,
      totalMs: performance.now() - workspaceStart,
    },
    engine,
  };
}
// The `vite` package is never bundled: configs and compiler plugins only
// need its `defineConfig` identity plus the two runtime helpers compiler
// plugins actually call (`version`, `createFilter`). The real package drags
// native-only transitive deps (lightningcss) that no browser resolves.
// Served always-on in config evaluation (both flavors: compiler plugins
// import it regardless of config style), at the bare and esm.sh-absolute
// (`/vite@RANGE`) spellings.
const VIRTUAL_VITE_CODE = `export const defineConfig = (c) => c;
export const version = "7.0.0";
export const createFilter = (include, exclude) => {
  const patterns = (Array.isArray(include) ? include : include === undefined ? [] : [include])
    .map((p) => (typeof p === "string" ? new RegExp(p.split("*").join(".*")) : p));
  const anti = (Array.isArray(exclude) ? exclude : exclude === undefined ? [] : [exclude])
    .map((p) => (typeof p === "string" ? new RegExp(p.split("*").join(".*")) : p));
  return (id) =>
    (patterns.length === 0 || patterns.some((p) => p.test(id))) &&
    !anti.some((p) => p.test(id));
};
export const mergeConfig = (a, b) => ({ ...a, ...b });
// Official-plugin target (Step 3): @vitejs/plugin-vue and
// @sveltejs/vite-plugin-svelte import these named helpers. Pure path/query
// predicates emulate faithfully; esbuild-backed transforms and resolveConfig
// stay absent (undefined), which both plugins treat as "optimizer off".
export const normalizePath = (p) => (typeof p === "string" ? p.replace(/\\\\/g, "/") : p);
export const isCSSRequest = (id) => /\\.(css|less|sass|scss|styl|stylus|pcss|postcss)($|\\?)/.test(id ?? "");
export const formatPostcssSourceMap = async () => undefined;
export const transformWithEsbuild = async () => { throw new Error("transformWithEsbuild is unavailable in the browser"); };
export const preprocessCSS = async () => { throw new Error("preprocessCSS is unavailable in the browser"); };
export const resolveConfig = async () => { throw new Error("resolveConfig is unavailable in the browser"); };
export const defaultClientMainFields = ["browser", "module", "jsnext:main", "jsnext"];
export const defaultServerMainFields = ["module", "jsnext:main", "jsnext"];
export const defaultClientConditions = ["browser", "module", "import", "default"];
export const defaultServerConditions = [];
export const searchForWorkspaceRoot = (root) => root ?? "/";
// loadEnv reads .env files for SVELTE_INSPECTOR_* inspector toggles; the
// browser workspace has no dotenv layer, so it answers empty (defaults).
export const loadEnv = () => ({});
export default { defineConfig, version, createFilter, mergeConfig, normalizePath, isCSSRequest };
`;

/**
 * Bundles a workspace config file with `rolldown()` and imports it via a
 * `Blob` URL. Shared by `loadVentConfig` and `loadViteConfigPlugins`: the
 * plugin stack (compatibility → registry → VFS) plus node shims are
 * identical; only the framework stub module differs. Returns the config
 * value (`default` export or module namespace), or `null` with a diagnostic
 * already pushed when the config is missing or fails.
 */
async function evaluateConfigFile(input: {
  readonly files: Readonly<Record<string, string>>;
  readonly map: ImportMap;
  readonly fetch: (url: string) => Promise<string>;
  readonly mode: "development" | "production";
  readonly configPath: string;
  readonly stubSource: string;
  readonly stubPrefix?: string;
  readonly stubCode: string;
  readonly diagnostics: Array<Diagnostic>;
}): Promise<{
  readonly value: unknown;
  readonly snapshot: Map<string, string> | null;
} | null> {
  const { files, map, fetch, mode, configPath } = input;
  ensureBrowserGlobals(mode);
  const registry = createRegistryPlugin(map, { fetch });
  const { stubSource, stubCode, stubPrefix } = input;
  const virtualStubId = "\0vent-config-stub";
  const virtualViteId = "\0vent-vite-stub";
  // Node shims for compiler internals (`@babel/core`'s config-chain lookup,
  // `vite-plugin-solid`'s solid-refresh inlining) that reach for `node:fs`
  // and `node:module` at import time. `node:fs` reads the workspace file map
  // through the sandbox VFS; `node:module` stubs `createRequire`; every
  // other lookup reports absence (ENOENT/false) — except the solid-refresh
  // runtime text, which answers empty (full reloads, not HMR injection).
  const virtualNodeFs = renderVirtualNodeFsModule(files, {
    configContext: true,
    compilerProbePaths: ["solid-refresh"],
  });
  const hasVueCompiler =
    files["package.json"] !== undefined &&
    files["package.json"].includes('"vue"');
  // Framework manifests official plugins require() for version gating:
  // read once through the registry's shared manifest fetch before
  // bundling, embedded as JSON. Failures pin null (the require throws a
  // clear unavailable error).
  const manifestJson = async (name: string): Promise<string> => {
    try {
      const parsed = await registry.manifest(name);
      if (parsed === null || typeof parsed !== "object") return "null";
      return JSON.stringify(parsed);
    } catch {
      return "null";
    }
  };
  const vueManifestJson = await manifestJson("vue");
  const svelteManifestJson = await manifestJson("svelte");
  const virtualNodeModule = `${hasVueCompiler ? 'import * as __vueCompilerSfc from "vue/compiler-sfc";\n' : "const __vueCompilerSfc = null;\n"}const __manifestCache = { "vue/package.json": ${vueManifestJson}, "svelte/package.json": ${svelteManifestJson} };
import * as __nodeTty from "node:tty";
import * as __nodeUtil from "node:util";
import * as __nodeProcess from "node:process";
import * as __nodePath from "node:path";
import * as __nodeFs from "node:fs";
import * as __nodeUrl from "node:url";
import * as __nodeCrypto from "node:crypto";
import * as __nodePerfHooks from "node:perf_hooks";
export const createRequire = (from) => {
  const resolve = (id) => id;
  // Bundled CJS (debug's node build inside plugin-vue) requires builtins by
  // bare name: route every shimmed builtin back to its virtual module.
  // plugin-vue also loads its compiler through createRequire("vue/compiler-sfc")
  // so pnpm/node trees share one copy with the workspace's vue; the static
  // import above resolves through the registry to the browser ESM build in
  // vue workspaces (absent otherwise, so non-vue configs still evaluate).
  const builtinModules = {
    "tty": __nodeTty, "node:tty": __nodeTty,
    "util": __nodeUtil, "node:util": __nodeUtil,
    "process": __nodeProcess, "node:process": __nodeProcess,
    "path": __nodePath, "node:path": __nodePath,
    "fs": __nodeFs, "node:fs": __nodeFs,
    "url": __nodeUrl, "node:url": __nodeUrl,
    "crypto": __nodeCrypto, "node:crypto": __nodeCrypto,
    "perf_hooks": __nodePerfHooks, "node:perf_hooks": __nodePerfHooks,
  };
  const req = (id) => {
    if (id === "vue/compiler-sfc") {
      if (__vueCompilerSfc === null) throw new Error("vue/compiler-sfc is unavailable: workspace has no vue dependency");
      return __vueCompilerSfc;
    }
    // Official plugins version-gate on the framework manifest
    // (plugin-vue tryRequire("vue/package.json"), vite-plugin-svelte
    // createRequire("svelte/package.json")): the manifests ride the
    // registry at known URLs, fetched once and pinned per config eval.
    if (id === "vue/package.json" || id === "svelte/package.json") {
      const cached = __manifestCache[id];
      if (cached !== undefined && cached !== null) return cached;
      throw new Error("require(" + id + ") is unavailable: manifest not in registry map");
    }
    if (id === "./package.json" || id === "../package.json" || id === "../../package.json") {
      const verMatch = typeof from === "string" ? /@([0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/.exec(from) : null;
      return { version: verMatch ? verMatch[1] : "0.0.0" };
    }
    const builtin = builtinModules[id];
    if (builtin !== undefined) return { ...builtin, default: builtin };
    throw new Error("require(" + id + ") is unavailable in the browser");
  };
  req.resolve = resolve;
  req.cache = {};
  req.extensions = {};
  req.main = undefined;
  return req;
};
export default { createRequire };
`;
  const virtualNodeProcess = renderNodeProcessShim(mode);
  // POSIX path emulation for official plugin config/request math
  // (@vitejs/plugin-vue SFC ids, vite-plugin-svelte id parsing). Pure string
  // ops, no disk: every input is already workspace-relative or URL-shaped.
  const virtualNodePath = `const split = (p) => String(p).split("/").filter((s) => s !== "" && s !== ".");
const norm = (parts, absolute) => {
  const out = [];
  for (const part of parts) {
    if (part === "..") { if (out.length > 0) out.pop(); }
    else out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/");
};
const isAbs = (p) => String(p).startsWith("/");
export const normalize = (p) => norm(split(p), isAbs(p)) || ".";
export const join = (...parts) => norm(split(parts.join("/")), parts.length > 0 && isAbs(parts[0]));
export const resolve = (...parts) => {
  let acc = [];
  for (const part of parts) {
    if (isAbs(part)) acc = split(part);
    else acc = acc.concat(split(part));
  }
  return norm(acc, true);
};
export const dirname = (p) => {
  const s = String(p);
  const i = s.lastIndexOf("/");
  if (i <= 0) return isAbs(s) ? "/" : ".";
  return s.slice(0, i) || "/";
};
export const basename = (p, ext) => {
  const s = String(p);
  const base = s.slice(s.lastIndexOf("/") + 1);
  return typeof ext === "string" && ext !== "" && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
};
export const extname = (p) => {
  const base = basename(p);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i);
};
export const relative = (from, to) => {
  const a = split(from);
  const b = split(to);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return [...Array(a.length - i).fill(".."), ...b.slice(i)].join("/") || ".";
};
export const isAbsolute = (p) => isAbs(p);
export const sep = "/";
export const delimiter = ":";
export const posix = { normalize, join, resolve, dirname, basename, extname, relative, isAbsolute, sep, delimiter };
export default { normalize, join, resolve, dirname, basename, extname, relative, isAbsolute, sep, delimiter, posix };
`;
  // URL helpers delegate to the platform URL; pathToFileURL/fileURLToPath
  // cover posix-style workspace paths only.
  const virtualNodeUrl = `export const URL = globalThis.URL;
export const URLSearchParams = globalThis.URLSearchParams;
export const fileURLToPath = (url) => {
  const href = typeof url === "string" ? url : String(url?.href ?? url);
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "file:") throw new Error("not a file URL");
    return decodeURIComponent(parsed.pathname);
  } catch {
    return String(href.startsWith("file://") ? href.slice("file://".length) : href);
  }
};
export const pathToFileURL = (path) => new URL("file://" + (String(path).startsWith("/") ? "" : "/") + String(path));
export default { fileURLToPath, pathToFileURL };
`;
  // util.inspect covers the debug/inprecation paths official plugins call;
  // TextEncoder/TextDecoder ride the platform globals.
  const virtualNodeUtil = `export const inspect = (value, opts) => {
  try {
    const depth = typeof opts === "object" && opts !== null ? opts.depth : undefined;
    return JSON.stringify(value, (_key, val) => typeof val === "function" ? "[Function]" : val, typeof depth === "number" && depth >= 2 ? 2 : 0) ?? String(value);
  } catch { return String(value); }
};
export const format = (...args) => args.map((arg) => (typeof arg === "string" ? arg : inspect(arg))).join(" ");
export const deprecate = (fn) => fn;
export const debuglog = () => () => undefined;
export const styleText = (format, text) => String(text);
export const promisify = (fn) => (...args) => new Promise((resolve, reject) => fn(...args, (error, value) => (error ? reject(error) : resolve(value))));
export const callbackify = (fn) => (...args) => {
  const cb = args.pop();
  fn(...args).then((value) => cb(null, value), (error) => cb(error));
};
export const isArray = Array.isArray;
export const TextEncoder = globalThis.TextEncoder;
export const TextDecoder = globalThis.TextDecoder;
export default { inspect, format, deprecate, debuglog };
`;
  // Synchronous sha256 for plugin-vue descriptor hashing and svelte's
  // safeBase64Hash: WebCrypto is async, so this ships a compact pure-JS
  // implementation (public-domain style rotate/shift construction).
  const virtualNodeCrypto = `const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
function sha256Bytes(bytes) {
  const bitLen = bytes.length * 8;
  const padded = [...bytes, 0x80];
  while ((padded.length % 64) !== 56) padded.push(0);
  const hi = Math.floor(bitLen / 4294967296);
  const lo = bitLen >>> 0;
  padded.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a, h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = ((padded[off + i * 4] << 24) | (padded[off + i * 4 + 1] << 16) | (padded[off + i * 4 + 2] << 8) | padded[off + i * 4 + 3]) >>> 0;
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i += 1) {
    out[i * 4] = (words[i] >>> 24) & 255; out[i * 4 + 1] = (words[i] >>> 16) & 255;
    out[i * 4 + 2] = (words[i] >>> 8) & 255; out[i * 4 + 3] = words[i] & 255;
  }
  return out;
}
const toBytes = (data) => {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  return new TextEncoder().encode(String(data));
};
// md5 for vite-plugin-svelte's safeBase64Hash cache keys (content
// addressing, not security): compact pure-JS round construction.
function md5Bytes(bytes) {
  const s = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const T = [];
  for (let i = 0; i < 64; i += 1) T.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  const bitLen = bytes.length * 8;
  const padded = [...bytes, 0x80];
  while ((padded.length % 64) !== 56) padded.push(0);
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 4294967296);
  padded.push(lo & 255, (lo >>> 8) & 255, (lo >>> 16) & 255, (lo >>> 24) & 255, hi & 255, (hi >>> 8) & 255, (hi >>> 16) & 255, (hi >>> 24) & 255);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) M[i] = (padded[off + i * 4] | (padded[off + i * 4 + 1] << 8) | (padded[off + i * 4 + 2] << 16) | (padded[off + i * 4 + 3] << 24)) >>> 0;
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i += 1) {
      let F;
      let g;
      if (i < 16) { F = ((B & C) | (~B & D)) >>> 0; g = i; }
      else if (i < 32) { F = ((D & B) | (~D & C)) >>> 0; g = (5 * i + 1) % 16; }
      else if (i < 48) { F = (B ^ C ^ D) >>> 0; g = (3 * i + 5) % 16; }
      else { F = (C ^ (B | ~D)) >>> 0; g = (7 * i) % 16; }
      F = (F + A + T[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << s[i]) | (F >>> (32 - s[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const words = [a0, b0, c0, d0];
  const out = new Uint8Array(16);
  for (let i = 0; i < 4; i += 1) {
    out[i * 4] = words[i] & 255; out[i * 4 + 1] = (words[i] >>> 8) & 255;
    out[i * 4 + 2] = (words[i] >>> 16) & 255; out[i * 4 + 3] = (words[i] >>> 24) & 255;
  }
  return out;
}
const digestBytes = (algorithm, bytes) => {
  if (algorithm === "sha256") return sha256Bytes(bytes);
  if (algorithm === "md5") return md5Bytes(bytes);
  throw new Error("unsupported hash algorithm: " + algorithm);
};
const encodeHash = (bytes, encoding) => {
  if (encoding === "hex") return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (encoding === "base64" || encoding === "base64url") {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    const b64 = btoa(bin);
    return encoding === "base64url" ? b64.replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "") : b64;
  }
  return bytes;
};
export const hash = (algorithm, data, encoding) => {
  return encodeHash(digestBytes(algorithm, toBytes(data)), encoding);
};
export const createHash = (algorithm) => {
  const chunks = [];
  const self = {
    update(data) { chunks.push(toBytes(data)); return self; },
    digest(encoding) {
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const flat = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { flat.set(c, off); off += c.length; }
      return encodeHash(digestBytes(algorithm, flat), encoding);
    },
  };
  return self;
};
export const randomUUID = () => (globalThis.crypto?.randomUUID?.() ?? "00000000-0000-4000-8000-000000000000");
export default { hash, createHash, randomUUID };
`;
  // Timing/tty absence: official plugins only read performance.now through
  // perf_hooks or isatty for log color; both degrade cleanly.
  const virtualNodePerfHooks = `export const performance = globalThis.performance;
export default { performance };
`;
  const virtualNodeTty = `export const isatty = () => false;
export default { isatty };
`;
  // vitefu crawls node_modules on disk; the browser has no node_modules —
  // the VFS plus the lock map are the dependency tree. This virtual module
  // implements vitefu's API over the workspace files with identical
  // signatures (verified against vitefu 1.1.3 sources). It also sidesteps
  // a broken jspm.io optimizer build of vitefu whose sync chunk exports
  // `void 0` for the `isDep*` predicates (observed as
  // `TypeError: (void 0) is not a function` in the svelte plugin's config
  // hook when bundling the registry build).
  const virtualVitefu = `import fsSync from "node:fs";
import fs from "node:fs/promises";
const parseIncludeStr = (id) => {
  const i = id.lastIndexOf(">");
  return i === -1 ? id : id.slice(i + 1).trim();
};
export const isDepIncluded = (dep, optimizeDepsInclude) =>
  optimizeDepsInclude.some((id) => parseIncludeStr(id) === dep);
export const isDepExcluded = (dep, optimizeDepsExclude) => {
  dep = parseIncludeStr(dep);
  return optimizeDepsExclude.some((id) => id === dep || dep.startsWith(id + "/"));
};
const isMatch = (target, pattern) => {
  if (Array.isArray(pattern)) return pattern.some((p) => isMatch(target, p));
  if (typeof pattern === "string") return target === pattern;
  if (pattern instanceof RegExp) return pattern.test(target);
  return false;
};
export const isDepNoExternaled = (dep, ssrNoExternal) =>
  ssrNoExternal === true ? true : isMatch(dep, ssrNoExternal);
export const isDepExternaled = (dep, ssrExternal) => {
  if (ssrExternal === true) return false;
  if (ssrExternal === undefined) return false;
  return Array.isArray(ssrExternal) ? ssrExternal.includes(dep) : isMatch(dep, ssrExternal);
};
// The VFS holds exactly one package.json (the workspace root): the walk
// terminates there instead of climbing a disk tree.
export const findClosestPkgJsonPath = async (dir, predicate) => {
  let current = String(dir ?? "/");
  for (;;) {
    const candidate = current.endsWith("/") ? current + "package.json" : current + "/package.json";
    let text = null;
    try {
      text = await fs.readFile(candidate, "utf8");
    } catch { text = null; }
    if (text !== null) {
      if (typeof predicate !== "function") return candidate;
      try {
        if (await predicate(candidate)) return candidate;
      } catch { /* predicate failure skips this level */ }
    }
    if (current === "/" || current === "") return undefined;
    const slash = current.lastIndexOf("/");
    current = slash <= 0 ? "/" : current.slice(0, slash);
  }
};
export const findDepPkgJsonPath = async (dep, parent) => {
  void parent;
  // Workspace deps have no on-disk manifests; the registry lock map (not
  // the VFS) is their source of truth, and it is not visible here.
  void dep;
  return undefined;
};
export const pkgNeedsOptimization = async () => false;
export const crawlFrameworkPkgs = async (options) => {
  const root = options?.root ?? "/";
  const pkgJsonPath = await findClosestPkgJsonPath(root);
  if (!pkgJsonPath) {
    return { optimizeDeps: { include: [], exclude: [] }, ssr: { noExternal: [], external: [] } };
  }
  let pkgJson = {};
  try {
    pkgJson = JSON.parse(await fs.readFile(pkgJsonPath, "utf8"));
  } catch {
    return { optimizeDeps: { include: [], exclude: [] }, ssr: { noExternal: [], external: [] } };
  }
  // One-shot Rolldown builds have no optimizer pass: every workspace dep
  // bundles directly, so the crawl reports no includes/excludes. The
  // framework package itself still needs the svelte export condition,
  // which the caller (buildExtraConfigForDependencies) adds separately.
  const deps = Object.keys(pkgJson.dependencies ?? {});
  const viteUserConfig = options?.viteUserConfig ?? {};
  const userExclude = viteUserConfig.optimizeDeps?.exclude ?? [];
  void deps;
  return {
    optimizeDeps: { include: [], exclude: [...userExclude] },
    ssr: { noExternal: [], external: [] },
  };
};
export default { isDepIncluded, isDepExcluded, isDepNoExternaled, isDepExternaled, findClosestPkgJsonPath, findDepPkgJsonPath, pkgNeedsOptimization, crawlFrameworkPkgs };
`;
  const virtualNodeId = (source: string): string | null => {
    if (source === "vitefu") return "\0vitefu";
    if (source === stubSource) return virtualStubId;
    if (stubPrefix !== undefined && source.startsWith(stubPrefix))
      return virtualStubId;
    if (source === "vite" || source.startsWith("/vite@")) return virtualViteId;
    const vfsId = resolveVirtualNodeFs(source);
    if (vfsId === VIRTUAL_NODE_FS_ID || source === VIRTUAL_NODE_FS_ID)
      return "\0node-fs";
    if (
      vfsId === VIRTUAL_NODE_FS_PROMISES_ID ||
      source === VIRTUAL_NODE_FS_PROMISES_ID
    )
      return "\0node-fs-promises";
    if (
      source === "node:module" ||
      source === "/node/module.mjs" ||
      source === "module"
    ) {
      return "\0node-module";
    }
    if (
      source === "node:process" ||
      source === "/node/process.mjs" ||
      source === "process"
    ) {
      return "\0node-process";
    }
    // Official-plugin shims (see bodies above): default + named imports both
    // resolve, including esm.sh's `/node/<name>.mjs` rewrite spellings.
    const shimmed: ReadonlyArray<readonly [string, string]> = [
      ["node:path", "\0node-path"],
      ["path", "\0node-path"],
      ["node:url", "\0node-url"],
      ["url", "\0node-url"],
      ["node:util", "\0node-util"],
      ["util", "\0node-util"],
      ["node:crypto", "\0node-crypto"],
      ["node:perf_hooks", "\0node-perf-hooks"],
      ["node:tty", "\0node-tty"],
    ];
    for (const [name, id] of shimmed) {
      if (
        source === name ||
        source === `/node/${name.replace(/^node:/, "")}.mjs`
      ) {
        return id;
      }
    }
    return null;
  };
  const virtualNodeLoad = (id: string): string | null => {
    if (id === virtualStubId) return stubCode;
    if (id === virtualViteId) return VIRTUAL_VITE_CODE;
    if (id === "\0node-fs") return virtualNodeFs;
    if (id === "\0node-fs-promises") return renderVirtualNodeFsPromisesModule();
    if (id === "\0node-module") return virtualNodeModule;
    if (id === "\0node-process") return virtualNodeProcess;
    if (id === "\0node-path") return virtualNodePath;
    if (id === "\0node-url") return virtualNodeUrl;
    if (id === "\0node-util") return virtualNodeUtil;
    if (id === "\0node-crypto") return virtualNodeCrypto;
    if (id === "\0node-perf-hooks") return virtualNodePerfHooks;
    if (id === "\0node-tty") return virtualNodeTty;
    if (id === "\0vitefu") return virtualVitefu;
    return null;
  };
  let bundleObj: BundleHandle | null = null;
  const embeddedModules = readEmbeddedModules(files);
  try {
    const rolldown = await loadRolldown();
    const built: unknown = await rolldown({
      input: configPath,
      cwd: "/",
      transform: { target: "es2022" },
      onwarn: (): void => undefined,
      plugins: [
        {
          // Embedded modules are the escape hatch for packages that are
          // not on a registry yet. The app build resolves them before the
          // registry; the config build must see the same table, or a config
          // that imports such a package fails while its app succeeds.
          name: "vent:embedded",
          resolveId(source: string): string | null {
            return Object.hasOwn(embeddedModules, source)
              ? virtualEmbedModule(source)
              : null;
          },
          load(moduleId: string): string | null {
            if (!moduleId.startsWith(VIRTUAL_EMBED_PREFIX)) return null;
            return (
              embeddedModules[moduleId.slice(VIRTUAL_EMBED_PREFIX.length)] ??
              null
            );
          },
        },
        {
          name: "vent:compatibility",
          resolveId(
            source: string,
            importer: string | undefined,
          ): string | null {
            // Virtual node shims win over everything in config context: the
            // real unenv builds throw on use (`require.resolve`), while the
            // shims emulate an empty disk the compilers tolerate.
            const virtual = virtualNodeId(source);
            if (virtual !== null) return virtual;
            const verdict = classifySpecifier(source, importer ?? configPath, {
              configContext: true,
            });
            if (verdict.kind === "polyfill") return verdict.url;
            if (verdict.kind === "refused") {
              input.diagnostics.push(verdict.diagnostic);
              throw new Error(verdict.diagnostic.message);
            }
            return null;
          },
        },
        {
          name: "vent-registry",
          resolveId: async (
            source: string,
            importer: string | undefined,
            options?: { readonly kind?: string },
          ): Promise<
            string | { readonly id: string; readonly external: boolean } | null
          > => {
            // Compiler-internal node shims resolve before the registry: the
            // real packages (unenv stubs that throw, native bindings) never
            // load in the browser.
            const virtual = virtualNodeId(source);
            if (virtual !== null) return virtual;
            const resolved = await registry.resolveId(source, importer);
            const isBareSpec =
              !source.startsWith(".") &&
              !source.startsWith("/") &&
              !source.includes("://");
            const isViteOrUnpluginPkg =
              /(?:^|\/)(?:vite-plugin-|rollup-plugin-|unplugin(?:$|\/|-)|@vitejs\/|@sveltejs\/)/.test(
                source,
              );
            if (
              resolved !== null &&
              isBareSpec &&
              (options?.kind === "dynamic-import" || !isViteOrUnpluginPkg)
            ) {
              if (resolved.startsWith("https://esm.sh/")) {
                const standalone = resolved.startsWith("https://esm.sh/*")
                  ? `https://esm.sh/${resolved.slice("https://esm.sh/*".length)}`
                  : resolved;
                return { id: standalone, external: true };
              }
              const jspmMatch =
                /^https:\/\/ga\.jspm\.io\/npm:((?:@[^/]+\/)?[^/@]+)@([^/]+)\//.exec(
                  resolved,
                );
              const pkgName = jspmMatch?.[1];
              const pkgVer = jspmMatch?.[2];
              if (pkgName !== undefined && pkgVer !== undefined) {
                const sub = source.startsWith(`${pkgName}/`)
                  ? source.slice(pkgName.length)
                  : "";
                return {
                  id: `https://esm.sh/${pkgName}@${pkgVer}${sub}`,
                  external: true,
                };
              }
            }
            return resolved;
          },
          load: async (
            id: string,
          ): Promise<
            string | { readonly code: string; readonly moduleType: "js" } | null
          > => {
            const virtual = virtualNodeLoad(id);
            if (virtual !== null) return virtual;
            return registryLoad((rid) => registry.load(rid), fetch, id);
          },
        },
        {
          name: "vent:vfs",
          resolveId(
            source: string,
            importer: string | undefined,
          ): string | null {
            if (Object.hasOwn(files, source)) return source;
            const rel = resolveRelative(source, importer);
            if (rel !== null) {
              const found = pickStub(files, rel);
              if (found !== null) return found;
            }
            return null;
          },
          load(moduleId: string): string | null {
            const direct = files[moduleId];
            return direct ?? null;
          },
        },
      ],
    });
    if (!isBundleHandle(built)) {
      throw new Error(
        `${configPath}: rolldown returned an unusable build handle`,
      );
    }
    bundleObj = built;
    const out = await bundleObj.generate({
      format: "esm",
      inlineDynamicImports: true,
    });
    let code: string | undefined;
    for (const item of out.output) {
      if (item.type === "chunk" && typeof item.code === "string") {
        code = item.code;
        break;
      }
    }
    if (code === undefined) {
      input.diagnostics.push({
        path: configPath,
        severity: "error",
        code: "bundle-error",
        message: `${configPath}: rolldown emitted no chunk`,
      });
      return null;
    }
    const blobUrl = URL.createObjectURL(
      new Blob([code], { type: "text/javascript" }),
    );
    try {
      const loaded: unknown = await import(blobUrl);
      // The VFS module publishes its file map on import; read it in the
      // same synchronous run — awaits interleave here across concurrent
      // evaluations, and a later read could grab another config's map.
      const snapshot: Map<string, string> | undefined =
        globalThis.__ventLastSnapshot;
      const value: unknown =
        typeof loaded === "object" && loaded !== null
          ? (fieldOf(loaded, "default") ?? loaded)
          : loaded;
      return {
        value,
        snapshot: snapshot instanceof Map ? snapshot : null,
      };
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch (error) {
    input.diagnostics.push({
      path: configPath,
      severity: "error",
      code: "bundle-error",
      message: workerErrorMessage(error, `config compile ${configPath}`),
    });
    return null;
  } finally {
    if (bundleObj !== null) {
      await bundleObj.close();
    }
  }
}

/**
 * Reads embedded virtual modules persisted under
 * `vent.json#__embed_modules__`. Entries are keyed by import specifier with
 * raw module source as the value.
 */
function readEmbeddedModules(
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const ventJson = files["vent.json"];
  if (ventJson === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(ventJson);
    if (typeof parsed !== "object" || parsed === null) return {};
    const modules: unknown = fieldOf(parsed, "__embed_modules__");
    if (typeof modules !== "object" || modules === null) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(modules)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Import-map targets are URL-shaped (`/src/shim.ts`), while workspace files
 * are keyed without the leading slash. Returning the URL-shaped target as a
 * module id makes every loader miss it — a registry module importing
 * `process` then fails with "could not load src/process-shim.ts" — so a
 * root-relative target that names a workspace file normalizes to that file's
 * key. Targets that are URLs, bare specifiers, or names of no workspace file
 * pass through unchanged.
 */
export function normalizeImportTargets(
  custom: Readonly<Record<string, unknown>>,
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const [key, value] of Object.entries(custom)) {
    if (typeof value !== "string") continue;
    imports[key] =
      value.startsWith("/") && files[value.slice(1)] !== undefined
        ? value.slice(1)
        : value;
  }
  return imports;
}

/**
 * Merges a host-pinned import map persisted under
 * `vent.json#importMap` over the registry-resolved map. The pinned entries
 * win so hosts can point bare specifiers at unreleased local modules.
 */
function mergeCustomImportMap(
  map: ImportMap,
  files: Readonly<Record<string, string>>,
): ImportMap {
  const ventJson = files["vent.json"];
  if (ventJson === undefined) return map;
  try {
    const parsed: unknown = JSON.parse(ventJson);
    if (typeof parsed !== "object" || parsed === null) return map;
    const custom: unknown = fieldOf(parsed, "importMap");
    if (typeof custom !== "object" || custom === null) return map;
    const customRecord: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(custom))
      customRecord[key] = entry;
    const imports: Record<string, string> = {
      ...map.imports,
      ...normalizeImportTargets(customRecord, files),
    };
    return map.scopes === undefined
      ? { imports }
      : { imports, scopes: map.scopes };
  } catch {
    return map;
  }
}

/** Custom import map entries win over registry resolution. */
async function resolveWithCustomMap(
  mergedMap: ImportMap,
  registry: {
    resolveId: (
      source: string,
      importer: string | undefined,
    ) => string | null | Promise<string | null>;
  },
  source: string,
  importer: string | undefined,
): Promise<string | null> {
  // Custom entries shortcut the registry, but re-export stubs still need
  // following: route back through `resolveId` so direct map hits reach
  // the same stub logic as registry pins (a stub URL imports fine nowhere).
  const custom = mergedMap.imports[source];
  if (custom !== undefined) {
    if (
      (custom.endsWith(".mjs") || custom.endsWith(".js")) &&
      custom.startsWith("http")
    ) {
      const followed = await registry.resolveId(source, importer);
      if (followed !== null) return followed;
    }
    return custom;
  }
  return registry.resolveId(source, importer);
}

const VIRTUAL_EMBED_PREFIX = "\0vent-embed:";

function virtualEmbedModule(specifier: string): string {
  return `${VIRTUAL_EMBED_PREFIX}${specifier}`;
}

/**
 * Evaluates a workspace's `vent.config.ts` (or `.js`) and returns its
 * normalized config. Real Vite and Rolldown plugins both arrive here, so
 * plugins run the same `prepareVitePlugins` lifecycle adaptation as
 * `vite.config.ts` (config/configResolved hooks honored; server-only
 * plugins warned); inline `{ name, transform }` objects pass through
 * unchanged. Missing config returns an empty config silently.
 */
export interface VentConfigEvaluation {
  readonly config: VentConfig;
  readonly plugins: ReadonlyArray<RolldownPlugin>;
  readonly conditions: ReadonlyArray<string>;
  readonly hotUpdateHooks: ReadonlyArray<HotUpdateHook>;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  // Workspace files the config's module graph (and `config`/`configResolved`
  // hooks) read through the sandbox VFS while evaluating: the cache key
  // covers exactly these, so a token file edit re-evaluates while an
  // unrelated edit keeps the warm entry.
  readonly readFiles: ReadonlyArray<string>;
  // The evaluated config's VFS file map: plugin closures keep reading
  // through it during app builds, so the client syncs it with current
  // workspace bytes before every build. Null when no config evaluated.
  readonly snapshot: Map<string, string> | null;
}

/**
 * Runs one config evaluation with read collection installed: the sandbox
 * VFS reports every file the module graph (and `config`/`configResolved`
 * hooks) reads, and the caller keys the cache on exactly those. Scoped to
 * this evaluation only — a stale set would pin another config's files
 * into this evaluation's key.
 */
async function collectEvaluationReads<T>(
  work: () => Promise<T>,
): Promise<{ readonly result: T; readonly readFiles: ReadonlyArray<string> }> {
  const previous: Set<string> | undefined = globalThis.__ventConfigReadSet;
  const collected = new Set<string>();
  globalThis.__ventConfigReadSet = collected;
  try {
    const result = await work();
    return { result, readFiles: [...collected].sort() };
  } finally {
    globalThis.__ventConfigReadSet = previous;
  }
}

export async function loadVentConfig(
  files: Readonly<Record<string, string>>,
  map: ImportMap,
  fetch: (url: string) => Promise<string>,
  mode: "development" | "production",
): Promise<VentConfigEvaluation> {
  const diagnostics: Array<Diagnostic> = [];
  const configPath =
    files["vent.config.ts"] !== undefined
      ? "vent.config.ts"
      : files["vent.config.js"] !== undefined
        ? "vent.config.js"
        : null;
  if (configPath === null) {
    return {
      config: {},
      plugins: [],
      conditions: [],
      hotUpdateHooks: [],
      diagnostics,
      readFiles: [],
      snapshot: null,
    };
  }
  // A workspace plugin may import an unreleased package the host pinned in
  // `vent.json#importMap`; evaluation must see the same map the build does.
  const effectiveMap = mergeCustomImportMap(map, files);
  const { result: value, readFiles } = await collectEvaluationReads(() =>
    evaluateConfigFile({
      files,
      map: effectiveMap,
      fetch,
      mode,
      configPath,
      stubSource: "vent/config",
      stubCode: `export const defineVentConfig = (c) => c;\nexport default { defineVentConfig };\n`,
      diagnostics,
    }).then(async (evaluated) => {
      if (evaluated === null) return null;
      const config = normalizeVentConfig(evaluated.value);
      const prepared = await prepareVitePlugins(
        config.plugins ?? [],
        mode,
        diagnostics,
      );
      return { evaluated, config, prepared };
    }),
  );
  if (value === null) {
    return {
      config: {},
      plugins: [],
      conditions: [],
      hotUpdateHooks: [],
      diagnostics,
      readFiles: [],
      snapshot: null,
    };
  }
  const baseConditions = value.config.conditions ?? [];
  const conditions = [
    ...baseConditions,
    ...value.prepared.conditions.filter(
      (condition) => !baseConditions.includes(condition),
    ),
  ];
  return {
    config: value.config,
    plugins: value.prepared.plugins,
    conditions,
    hotUpdateHooks: value.prepared.hotUpdateHooks,
    diagnostics,
    readFiles,
    snapshot: value.evaluated.snapshot,
  };
}

/**
 * Evaluates a workspace's `vite.config.ts` (or `.js`) and returns its plugins
 * prepared for `rolldown({ plugins })`. Bundles the config with `rolldown()`
 * (providing a virtual `"vite"` module with `defineConfig`), imports it via
 * a `Blob` URL, extracts `config.plugins`, and runs `prepareVitePlugins`.
 */
export interface ViteConfigEvaluation {
  readonly plugins: ReadonlyArray<RolldownPlugin>;
  readonly conditions: ReadonlyArray<string>;
  readonly hotUpdateHooks: ReadonlyArray<HotUpdateHook>;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  // Same read-set contract as `VentConfigEvaluation.readFiles`.
  readonly readFiles: ReadonlyArray<string>;
  // Same live-map contract as `VentConfigEvaluation.snapshot`.
  readonly snapshot: Map<string, string> | null;
}

export async function loadViteConfigPlugins(
  files: Readonly<Record<string, string>>,
  map: ImportMap,
  fetch: (url: string) => Promise<string>,
  mode: "development" | "production",
): Promise<ViteConfigEvaluation> {
  const diagnostics: Array<Diagnostic> = [];
  const configPath =
    files["vite.config.ts"] !== undefined
      ? "vite.config.ts"
      : files["vite.config.js"] !== undefined
        ? "vite.config.js"
        : null;
  if (configPath === null) {
    return {
      plugins: [],
      conditions: [],
      hotUpdateHooks: [],
      diagnostics,
      readFiles: [],
      snapshot: null,
    };
  }
  // The flavor stub is the shared `vite` package stub (see above): the
  // config imports `defineConfig` from it, and compiler plugins import the
  // runtime helpers.
  const { result: value, readFiles } = await collectEvaluationReads(() =>
    evaluateConfigFile({
      files,
      map,
      fetch,
      mode,
      configPath,
      stubSource: "vite",
      stubPrefix: "/vite@",
      stubCode: VIRTUAL_VITE_CODE,
      diagnostics,
    }).then(async (evaluated) => {
      if (evaluated === null) return null;
      const pluginsValue: unknown =
        typeof evaluated.value === "object" && evaluated.value !== null
          ? fieldOf(evaluated.value, "plugins")
          : undefined;
      const rawPlugins = Array.isArray(pluginsValue) ? pluginsValue : [];
      const prepared = await prepareVitePlugins(rawPlugins, mode, diagnostics);
      return { evaluated, prepared };
    }),
  );
  if (value === null) {
    return {
      plugins: [],
      conditions: [],
      hotUpdateHooks: [],
      diagnostics,
      readFiles: [],
      snapshot: null,
    };
  }
  return {
    ...value.prepared,
    diagnostics,
    readFiles,
    snapshot: value.evaluated.snapshot,
  };
}

export interface ProbePackageInput {
  readonly spec: string;
  readonly name: string;
  readonly version: string | null;
  readonly map: ImportMap;
  readonly missing: ReadonlyArray<string>;
  readonly fetch: (url: string) => Promise<string>;
}

/**
 * Probes a resolved package spec by running an in-memory `bundleWorkspace`
 * trace of `import * as __vent_probe from "<name>"` and recording whether it
 * bundles cleanly (`supported`), crosses a polyfill/condition/CJS translation
 * seam (`seam`), or triggers a compatibility/resolution refusal (`refused`).
 */
export async function probePackageCompatibility(
  input: ProbePackageInput,
): Promise<PackageProbeResult> {
  const directVerdict = classifySpecifier(input.name, "package.json");
  if (directVerdict.kind === "refused") {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "refused",
      seams: [],
      diagnostics: [directVerdict.diagnostic],
    };
  }
  const entryUrl = input.map.imports[input.name];
  if (input.missing.length > 0 || entryUrl === undefined) {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "refused",
      seams: [],
      diagnostics: [
        {
          path: "package.json",
          severity: "error",
          code: "resolve-error",
          message: `could not resolve ${input.spec}`,
          remediation: `Pin a browser-resolvable version of ${input.name}, or replace it with a Web Platform API.`,
        },
      ],
    };
  }

  const seams = new Map<string, CompatSeam>();
  if (directVerdict.kind === "polyfill") {
    const vfsShim =
      directVerdict.url === "vent://vfs/node:fs" ||
      directVerdict.url === "vent://vfs/node:fs/promises";
    seams.set(`${vfsShim ? "vfs-sandbox" : "node-polyfill"}:${input.name}`, {
      kind: vfsShim ? "vfs-sandbox" : "node-polyfill",
      specifier: input.name,
      detail: vfsShim
        ? "Uses workspace-sandboxed OPFS virtual filesystem (confined to /; paths outside workspace throw EACCES)."
        : `Maps ${input.name} to browser polyfill ${directVerdict.url}; verify runtime behavior with a workspace test.`,
    });
  }
  if (
    entryUrl.includes("/browser") ||
    entryUrl.includes(".browser.") ||
    entryUrl.includes("target=browser")
  ) {
    seams.set(`browser-condition:${input.name}`, {
      kind: "browser-condition",
      specifier: input.name,
      detail:
        "Resolved conditional browser build; verify browser-specific API surface with a workspace test.",
    });
  }

  const wrappedFetch = async (url: string): Promise<string> => {
    if (url.startsWith("vent://vfs/")) {
      seams.set(`vfs-sandbox:${url}`, {
        kind: "vfs-sandbox",
        specifier: url,
        detail:
          "Uses workspace-sandboxed OPFS virtual filesystem (confined to /; paths outside workspace throw EACCES).",
      });
    } else if (url.startsWith("https://esm.sh/node/")) {
      seams.set(`node-polyfill:${url}`, {
        kind: "node-polyfill",
        specifier: url,
        detail: `Loads Tier-2 Node builtin shim ${url}; verify runtime behavior with a workspace test.`,
      });
    } else if (
      url.includes("/browser") ||
      url.includes(".browser.") ||
      url.includes("target=browser")
    ) {
      seams.set(`browser-condition:${url}`, {
        kind: "browser-condition",
        specifier: url,
        detail:
          "Resolved conditional browser build; verify browser-specific API surface with a workspace test.",
      });
    }
    const text = await input.fetch(url);
    if (
      text.includes("__commonJS") ||
      text.includes("module.exports") ||
      text.includes("exports.")
    ) {
      seams.set(`cjs-interop:${input.name}`, {
        kind: "cjs-interop",
        specifier: input.name,
        detail:
          "Wrapped from CommonJS to ESM by the registry provider; verify named/default import shape with a workspace test.",
      });
    }
    return text;
  };

  const probeEntry = "__vent_probe__.ts";
  const bundled = await bundleWorkspace({
    entries: { probe: probeEntry },
    files: {
      [probeEntry]: `import * as __vent_probe from ${JSON.stringify(input.name)};\nexport default __vent_probe;\n`,
    },
    map: input.map,
    fetch: wrappedFetch,
    env: { mode: "development", values: {} },
  });

  const diagnostics: Array<Diagnostic> = [...bundled.diagnostics];
  for (const unresolved of bundled.unresolved) {
    diagnostics.push({
      path: "package.json",
      severity: "error",
      code: "resolve-error",
      message: `could not resolve transitive import ${unresolved} from ${input.spec}`,
      remediation: `Pin a browser-resolvable version of ${input.name}, or replace it with a Web Platform API.`,
    });
  }

  if (diagnostics.some((d) => d.severity === "error")) {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "refused",
      seams: [...seams.values()],
      diagnostics,
    };
  }
  if (seams.size > 0) {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "seam",
      seams: [...seams.values()],
      diagnostics,
    };
  }
  return {
    spec: input.spec,
    name: input.name,
    version: input.version,
    status: "supported",
    seams: [],
    diagnostics,
  };
}
