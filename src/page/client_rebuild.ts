// packages/vent/src/page/client_rebuild.ts — the workspace rebuild pipeline.
//
// Extracted from client.ts without behavior change: rebuild serialization plus
// runRebuild's read, sync, config, demand, bundle, and broadcast phases.

import type { HmrBoundaries } from "../bundle/hmr.ts";
import { detectHmrBoundaries } from "../bundle/hmr.ts";
import type { HotUpdateHook } from "../bundle/vite_compat.ts";
import {
  bundleWorkspace,
  workspaceNeedsBundler,
  workerErrorMessage,
  type VentConfigEvaluation,
  type ViteConfigEvaluation,
} from "../bundle/bundle.ts";
import { classifySpecifier } from "../bundle/compatibility.ts";
import { discoverEntry } from "../bundle/probe.ts";
import {
  add,
  declaredRanges,
  isToolchainStub,
  parseSpec,
  syncWorkspace,
  unsupportedRanges,
  type ImportMap,
  type LockShape,
  type Manifest,
  type ResolveResult,
  type WorkspaceOutcome,
} from "../resolve/mod.ts";
import {
  DIAGNOSTICS_OPFS_PATH,
  IMPORTMAP_OPFS_PATH,
  artifactKeyForEntry,
  entryNameForModulePath,
  extractHtmlModuleScripts,
  opfsPathForArtifactKey,
} from "../sw/paths.ts";
import { collectImportSpecifiers } from "../bundle/single_thread.ts";
import { configKey } from "../bundle/config_cache.ts";
import { ASSET_STUB_RE, mapNodeModulesClimb } from "../bundle/assets.ts";
import { OPS_PREFIX, createVentApp } from "../sw/ops_app.ts";
import { createBrowserRegistry } from "./browser_registry.ts";
import { opfsWorkspaceFiles, resolveConditions } from "./resolve_workspace.ts";
import { isWorkspaceSourcePath } from "../opfs/opfs.ts";
import {
  BUNDLE_DEADLINE_MS,
  isConfigFileName,
  isObjectRecord,
  isResolveIdFn,
  isTextPath,
  readConfigEvaluation,
  syncSnapshot,
  withDeadline,
  withDemandMap,
} from "./client_shared.ts";
import type { ClientState } from "./client_state.ts";
import { requireClient } from "./client_state.ts";
import type { ConfigInputs } from "./client_types.ts";
import type { ScopedRegistries } from "./scoped_providers.ts";

export type RebuildFn = (
  notifyOrInput?:
    boolean | { readonly changedPath?: string; readonly silent?: boolean },
) => Promise<void>;

export interface RebuildHandles {
  readonly rebuild: RebuildFn;
  readonly runRebuild: (
    notify?: boolean,
    changedPath?: string,
  ) => Promise<void>;
}

export function createRebuild(state: ClientState): RebuildHandles {
  const diagnostics = state.diagnostics;
  const hostModules = state.hostModules;
  const registryFetch = state.registryFetch;
  const workspaceId = state.workspaceId;
  const options = state.options;
  const rebuild = async (
    notifyOrInput:
      | boolean
      | { readonly changedPath?: string; readonly silent?: boolean } = true,
  ): Promise<void> => {
    // `rebuild(false)` (boot, silent) vs `rebuild({ changedPath })`
    // (edits): the write that triggered the rebuild travels to the update
    // broadcast so the child can walk HMR boundaries. `silent` rebuilds
    // (seed init) skip the broadcast: the caller mounts the bytes itself,
    // and the echo would remount a live child for no gain.
    const notify =
      typeof notifyOrInput === "boolean"
        ? notifyOrInput
        : notifyOrInput.silent !== true;
    const changedPath =
      typeof notifyOrInput === "object" ? notifyOrInput.changedPath : undefined;
    const previous = state.rebuildTail;
    let release: (() => void) | undefined;
    state.rebuildTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      // A predecessor's failure belongs to its own caller: waiting outside
      // the try left `release` uncalled, so one rejected rebuild latched the
      // tail pending and every later rebuild queued forever.
      await previous.catch(() => undefined);
      await runRebuild(notify, changedPath);
    } finally {
      release?.();
    }
  };

  const runRebuild = async (
    notify = true,
    changedPath?: string,
  ): Promise<void> => {
    const rebuildStart = performance.now();
    const draft = {
      readMs: 0,
      resolveMs: 0,
      configMs: 0,
      bundleMs: 0,
      hmrMs: 0,
      writeMs: 0,
    };
    // Recorded on every exit path (missing entry, config failure, success):
    // a partial table still names where the time went.
    const finishTimings = (): void => {
      state.lastTimings = {
        ...draft,
        totalMs: performance.now() - rebuildStart,
      };
    };
    const active = state.requireStore();
    state.rebuildGeneration += 1;
    diagnostics.length = 0;
    const preSyncStart = performance.now();
    const mergeScoped = (
      fromConfig: ScopedRegistries | undefined,
    ): ScopedRegistries | undefined => {
      if (fromConfig === undefined && options.scopedRegistries === undefined) {
        return undefined;
      }
      return { ...fromConfig, ...options.scopedRegistries };
    };
    const preEval = await resolveConditions(active);
    const effectiveScoped = mergeScoped(preEval.scopedRegistries);
    const syncOnce = (
      provider: "esm.sh" | "jspm.io",
      conditions: ReadonlyArray<string>,
    ): Promise<ResolveResult<WorkspaceOutcome>> =>
      syncWorkspace(opfsWorkspaceFiles(active), [
        createBrowserRegistry(provider, conditions, effectiveScoped),
      ]);
    const registry = createBrowserRegistry(
      preEval.provider,
      preEval.conditions,
      effectiveScoped,
    );
    // Pre-sync probes (cheap, local, no network): a workspace with no entry
    // refuses here instead of after a minutes-long registry round, and
    // non-registry ranges diagnose up front. Config eval keeps its
    // post-sync map — only the early-outs move ahead of `syncWorkspace`.
    const preManifestRead = await active.readText("package.json");
    let preManifestJson: unknown = {};
    if (preManifestRead.ok) {
      try {
        preManifestJson = JSON.parse(preManifestRead.value);
      } catch {
        preManifestJson = {};
      }
    }
    for (const [name, range] of Object.entries(
      unsupportedRanges(preManifestJson),
    ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      diagnostics.push({
        path: "package.json",
        severity: "error",
        code: "unsupported-range",
        message: `${name}@${range} uses a non-registry range vent cannot install (workspace:/catalog:/link:/file:/portal:/npm:)`,
        remediation:
          "Replace it with a registry version range, or seed the workspace package's files directly.",
      });
    }
    draft.resolveMs = performance.now() - preSyncStart;
    const readStart = performance.now();
    const files: Record<string, string> = {};
    const blobs: Record<string, Uint8Array> = {};
    const allSourcePaths = (await active.list()).filter(
      (path) => isWorkspaceSourcePath(path) && path !== "vent.lock.json",
    );
    await Promise.all(
      allSourcePaths.map(async (path) => {
        if (isTextPath(path)) {
          const text = await active.readText(path);
          if (text.ok) files[path] = text.value;
        } else {
          const bytes = await active.read(path);
          if (bytes.ok) {
            blobs[path] = bytes.value;
            files[path] = "";
          }
        }
      }),
    );
    draft.readMs = performance.now() - readStart;
    if (discoverEntry(files) === undefined) {
      diagnostics.push({
        path: "src/main.ts",
        severity: "error",
        code: "missing-entry",
        message:
          'no workspace entry found (looked for HTML <script type="module"> or src/main.{tsx,jsx,ts,js,mjs}, src/index.{tsx,jsx,ts,js,mjs}, src/App.{tsx,jsx,ts})',
      });
      await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
      finishTimings();
      return;
    }
    const syncStart = performance.now();
    let synced = await syncWorkspace(opfsWorkspaceFiles(active), [registry]);
    draft.resolveMs += performance.now() - syncStart;
    const postSyncManifest = await active.readText("package.json");
    if (postSyncManifest.ok) {
      files["package.json"] = postSyncManifest.value;
    }
    const lockText = await active.readText("vent.lock.json");
    const emptyMap: ImportMap = { imports: {} };
    let map: ImportMap =
      lockText.ok && synced.ok ? (synced.value.lock.map ?? emptyMap) : emptyMap;
    // Discover bare subpath imports referenced by vent.config.{ts,js} (e.g.
    // `my-sdk/plugin`) before config evaluation: `syncWorkspace` only pins
    // root package names from `package.json`.
    const rawConfigForSubpaths =
      files["vent.config.ts"] ?? files["vent.config.js"] ?? "";
    if (rawConfigForSubpaths !== "") {
      const configSubpaths: string[] = [];
      for (const spec of collectImportSpecifiers(rawConfigForSubpaths)) {
        if (
          spec.startsWith("./") ||
          spec.startsWith("../") ||
          spec.startsWith("/") ||
          spec.startsWith("node:") ||
          spec.startsWith("vent/") ||
          spec === "vite" ||
          spec.includes("://") ||
          Object.hasOwn(map.imports, spec)
        ) {
          continue;
        }
        const pkgName = parseSpec(spec).name;
        const subpath = spec.startsWith(`${pkgName}/`)
          ? spec.slice(pkgName.length + 1)
          : "";
        if (subpath !== "") {
          const pin = synced.ok ? synced.value.lock.pins[pkgName] : undefined;
          const pinnedVer =
            pin !== undefined && "version" in pin ? pin.version : undefined;
          const qualified =
            pinnedVer !== undefined
              ? `${pkgName}@${pinnedVer}/${subpath}`
              : spec;
          configSubpaths.push(qualified);
        }
      }
      if (configSubpaths.length > 0) {
        const subRes = await registry.discover(configSubpaths);
        if (subRes.ok) {
          map = {
            imports: { ...map.imports, ...subRes.value.map.imports },
            ...(map.scopes !== undefined ||
            subRes.value.map.scopes !== undefined
              ? {
                  scopes: {
                    ...map.scopes,
                    ...subRes.value.map.scopes,
                  },
                }
              : {}),
          };
        }
      }
    }
    const configStart = performance.now();
    const modeNow: "development" | "production" = state.mode;
    // Exact for the common case (configs import packages, not workspace
    // source): the key is the config texts plus the manifest and lock map
    // they resolve against. A config that imports a relative workspace file
    // would hide that file's content from the key, so that shape falls back
    // to hashing every workspace file. Evaluations additionally report the
    // workspace files they read through the sandbox VFS (`readFiles`); the
    // previous rebuild's read-set joins the key so a token-file edit misses
    // while an unrelated edit keeps the warm entry.
    const configKeyFor = (
      configText: string,
      readSet: ReadonlyArray<string>,
    ): string =>
      configKey([
        configText,
        files["package.json"] ?? "",
        files["vent.json"] ?? "",
        preEval.provider,
        preEval.conditions.join(","),
        modeNow,
        JSON.stringify(map),
        ...[...readSet]
          .sort()
          .map((path) => `${path}\u0000${files[path] ?? ""}`),
        ...(/(?:from|import)\s*["']\.\.?\//.test(configText)
          ? Object.keys(files)
              .sort()
              .map((path) => `${path}\u0000${files[path] ?? ""}`)
          : []),
      ]);
    const ventConfigText = `${files["vent.config.ts"] ?? ""}\u0000${files["vent.config.js"] ?? ""}`;
    const ventConfigId = configKeyFor(ventConfigText, state.lastVentReadSet);
    const ventInput: ConfigInputs = { files, map, mode: modeNow };
    let vent: VentConfigEvaluation;
    try {
      vent = await readConfigEvaluation(
        state.ventConfigCache,
        ventConfigId,
        ventInput,
        "vent.config.ts evaluation",
      );
    } catch (error) {
      // A config build that never settles must not freeze the workspace:
      // name it, drop the poisoned cache entry, and keep the last artifacts.
      state.ventConfigCache.delete(ventConfigId);
      diagnostics.push({
        path: "vent.config.ts",
        severity: "error",
        code: "bundle-error",
        message: workerErrorMessage(error, "vent.config.ts evaluation"),
        remediation:
          "Reload the page; if it repeats, the browser's bundler runtime stalled (config evaluation).",
      });
      finishTimings();
      await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
      return;
    }
    state.lastVentReadSet = vent.readFiles;
    for (const diagnostic of vent.diagnostics) diagnostics.push(diagnostic);
    state.configAnalyzers = vent.config.analyzers ?? [];
    // Fresh config, fresh ops app: mounts come from the evaluated config
    // and handlers bind this live client. Runs every rebuild (not only on
    // config change) so a reverted evaluation never leaves a stale table.
    // The SW cannot see mount functions, so the page announces their paths:
    // the SW forwards exactly those (plus `/__vent/*`), and everything
    // else keeps the byte-identical GET-only dispatch.
    state.opsApp = createVentApp({
      client: requireClient(state),
      mounts: vent.config.server?.mount,
    });
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const mountPaths = [
        ...new Set(
          state.opsApp.routes
            .map((route) => route.path)
            .filter((path) => !path.startsWith(`${OPS_PREFIX}/`)),
        ),
      ];
      try {
        navigator.serviceWorker.controller?.postMessage({
          kind: "vent-ops-mounts",
          workspaceId,
          paths: mountPaths,
        });
      } catch {
        /* controller may be absent pre-claim; the next rebuild re-announces */
      }
    }
    const hasVentConfig =
      files["vent.config.ts"] !== undefined ||
      files["vent.config.js"] !== undefined;
    // The evaluated config wins over the pre-eval probe: a differing
    // provider or condition set re-syncs exactly once so discovery honors
    // the config without looping (the second load only reads entries).
    // Conditions union: the evaluated config's plugin-contributed
    // conditions (`vue`, `svelte`, …) add to the pre-eval capability
    // conditions (`development`, `solid`); neither side alone is complete
    // — a bare `vue()` plugin config never names `development`, and the
    // file sniff never names `vue`.
    const wantProvider = vent.config.provider ?? preEval.provider;
    const wantConditions = [
      ...new Set([...preEval.conditions, ...(vent.config.conditions ?? [])]),
    ];
    const sameConditions =
      wantConditions.length === preEval.conditions.length &&
      wantConditions.every((item) => preEval.conditions.includes(item));
    if (
      hasVentConfig &&
      (wantProvider !== preEval.provider || !sameConditions)
    ) {
      synced = await syncOnce(wantProvider, wantConditions);
      map = synced.ok ? (synced.value.lock.map ?? emptyMap) : emptyMap;
    }
    const demandStart = performance.now();
    const demandRegistry =
      hasVentConfig && (wantProvider !== preEval.provider || !sameConditions)
        ? createBrowserRegistry(wantProvider, wantConditions, effectiveScoped)
        : registry;
    const isPluginVirtual = async (
      spec: string,
      importer: string,
    ): Promise<boolean> => {
      for (const plugin of vent.plugins) {
        const candidate: unknown = isObjectRecord(plugin)
          ? plugin["resolveId"]
          : undefined;
        if (!isResolveIdFn(candidate)) continue;
        try {
          const hit = await Promise.resolve(
            candidate.call(plugin, spec, importer),
          );
          if (typeof hit === "string" && hit.length > 0) return true;
        } catch {
          /* ignore non-fatal probe failures */
        }
      }
      return false;
    };
    const demandNames = new Set<string>();
    const demandAssetSpecs = new Set<string>();
    if (synced.ok) {
      const customMap = await state.withCustomMap(active, { imports: {} });
      for (const [path, textValue] of Object.entries(files)) {
        if (isConfigFileName(path)) continue;
        if (path.endsWith(".test.ts") || path.endsWith(".test.js")) continue;
        if (path.endsWith(".json") || path.endsWith(".md")) continue;
        if (!isTextPath(path)) continue;
        for (const spec of collectImportSpecifiers(textValue)) {
          if (Object.hasOwn(hostModules, spec)) continue;
          if (Object.hasOwn(customMap.imports, spec)) continue;
          const climbed = mapNodeModulesClimb(spec, path);
          const bare = climbed ?? spec;
          if (Object.hasOwn(customMap.imports, bare)) continue;
          if (climbed === null) {
            if (
              bare.startsWith("./") ||
              bare.startsWith("../") ||
              bare.startsWith("/") ||
              bare.startsWith("data:") ||
              bare.startsWith("virtual:") ||
              bare.includes("://")
            ) {
              continue;
            }
          }
          if (await isPluginVirtual(spec, path)) continue;
          demandNames.add(parseSpec(bare).name);
          if (
            ASSET_STUB_RE.test(bare) ||
            /(?:^|[/?#])[^/?#]*\.json(?:[?#]|$)/.test(bare)
          ) {
            demandAssetSpecs.add(bare);
          }
        }
      }
      const manifestRead =
        files["package.json"] !== undefined
          ? { ok: true as const, value: files["package.json"] }
          : await active.readText("package.json");
      let manifestJson: unknown = {};
      if (manifestRead.ok) {
        try {
          manifestJson = JSON.parse(manifestRead.value);
        } catch {
          manifestJson = {};
        }
      }
      let workingDeclaration: Manifest = {
        dependencies: declaredRanges(manifestJson),
      };
      let workingLock: LockShape = synced.value.lock;
      const demandMissing: Array<string> = [];
      const demandErrors: Record<string, string> = {};
      if (demandAssetSpecs.size > 0) {
        const qualified = [...demandAssetSpecs].sort().map((spec) => {
          const slash = spec.indexOf("/");
          const name = slash === -1 ? spec : spec.slice(0, slash);
          const range = workingDeclaration.dependencies[name];
          if (slash === -1 || range === undefined || range === "") {
            return spec;
          }
          return `${name}@${range}${spec.slice(name.length)}`;
        });
        const assetRound = await demandRegistry.discover(qualified);
        if (assetRound.ok) {
          workingLock = withDemandMap(workingLock, assetRound.value);
        }
      }
      for (const name of [...demandNames].sort()) {
        if (isToolchainStub(name)) continue;
        if (Object.hasOwn(hostModules, name)) continue;
        if (workingLock.pins[name] !== undefined) continue;
        if (workingDeclaration.dependencies[name] !== undefined) continue;
        if (classifySpecifier(name, "package.json").kind !== "allowed")
          continue;
        const round = await add(
          name,
          workingDeclaration,
          workingLock,
          demandRegistry,
        );
        if (!round.ok) continue;
        workingDeclaration = round.value.manifest;
        workingLock = round.value.lock;
        for (const miss of round.value.missing) {
          if (
            !synced.value.missing.includes(miss) &&
            !demandMissing.includes(miss)
          ) {
            demandMissing.push(miss);
          }
        }
        for (const [key, value] of Object.entries(round.value.errors)) {
          demandErrors[key] = value;
        }
      }
      if (demandMissing.length > 0 || workingLock !== synced.value.lock) {
        const satisfied = new Set<string>();
        for (const key of Object.keys(workingLock.map.imports)) {
          const slash = key.indexOf("/");
          if (slash !== -1) satisfied.add(key.slice(0, slash));
        }
        const mergedMissing = [
          ...synced.value.missing,
          ...demandMissing,
        ].filter((miss) => !satisfied.has(parseSpec(miss).name));
        synced = {
          ok: true,
          value: {
            lock: workingLock,
            missing: mergedMissing,
            discovered: true,
            errors: { ...synced.value.errors, ...demandErrors },
          },
        };
        map = workingLock.map;
      }
    }
    if (synced.ok) {
      for (const missing of synced.value.missing) {
        const reason = synced.value.errors[missing];
        const referenced = demandNames.has(parseSpec(missing).name);
        const subpathPrefix = "resolve-subpath: ";
        const subpath =
          reason !== undefined && reason.startsWith(subpathPrefix);
        diagnostics.push({
          path: "package.json",
          severity: referenced ? "error" : "warn",
          code: subpath
            ? "resolve-subpath"
            : referenced
              ? "resolve-error"
              : "resolve-warning",
          message:
            reason === undefined
              ? `could not resolve ${missing}`
              : subpath
                ? `could not resolve ${missing}: ${reason.slice(subpathPrefix.length)}`
                : `could not resolve ${missing}: ${reason}`,
          remediation: `Pin a browser-resolvable version of ${parseSpec(missing).name}, or replace it with a Web Platform API.`,
        });
      }
    } else {
      diagnostics.push({
        path: "package.json",
        severity: "error",
        code: "resolve-error",
        message: synced.error.message,
      });
    }
    draft.resolveMs += performance.now() - demandStart;
    draft.configMs = performance.now() - configStart;
    // Discover module entries from `<script type="module" src="...">` across
    // workspace HTML files (Vite convention), falling back to conventional
    // `src/main.*` / `src/index.*` / `src/App.*` when HTML has no module tag.
    // The authoritative computation shares `discoverEntry` with the pre-sync
    // probe; `htmlEntries` additionally feeds multi-entry bundling below.
    const htmlEntries: Array<string> = [];
    for (const [path, content] of Object.entries(files)) {
      if (!path.endsWith(".html")) continue;
      for (const scriptPath of extractHtmlModuleScripts(content)) {
        if (
          files[scriptPath] !== undefined &&
          !htmlEntries.includes(scriptPath)
        ) {
          htmlEntries.push(scriptPath);
        }
      }
    }
    const entry = htmlEntries[0] ?? discoverEntry(files);
    if (entry === undefined) {
      diagnostics.push({
        path: "src/main.ts",
        severity: "error",
        code: "missing-entry",
        message:
          'no workspace entry found (looked for HTML <script type="module"> or src/main.{tsx,jsx,ts,js,mjs}, src/index.{tsx,jsx,ts,js,mjs}, src/App.{tsx,jsx,ts})',
      });
      await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
      finishTimings();
      return;
    }
    const extraEntries: Record<string, string> = {};
    for (const scriptPath of htmlEntries) {
      if (scriptPath === entry) continue;
      extraEntries[entryNameForModulePath(scriptPath)] = scriptPath;
    }
    const primaryHtmlAlias =
      htmlEntries[0] !== undefined
        ? entryNameForModulePath(htmlEntries[0])
        : null;
    const ventJson = await active.readText("vent.json");
    if (ventJson.ok) {
      try {
        const parsed: unknown = JSON.parse(ventJson.value);
        if (isObjectRecord(parsed)) {
          const raw: unknown = parsed["entries"];
          if (isObjectRecord(raw)) {
            for (const [key, value] of Object.entries(raw)) {
              if (key === "app") continue;
              if (typeof value === "string" && files[value] !== undefined) {
                extraEntries[key] = value;
              }
            }
          }
        }
      } catch {
        /* an unreadable vent.json keeps discovered entries */
      }
    }
    if (vent.config.entries !== undefined) {
      for (const [key, value] of Object.entries(vent.config.entries)) {
        if (key === "app") continue;
        if (files[value] !== undefined) extraEntries[key] = value;
      }
    }
    let emittedBundles: Array<string> = [];
    let hmrBoundaries: HmrBoundaries | undefined;
    let hmrModulePaths: ReadonlyArray<string> = [];
    let viteHotUpdateHooks: ReadonlyArray<HotUpdateHook> = [];
    const customHmrEvents: Array<Record<string, unknown>> = [];
    if (!workspaceNeedsBundler(files, state.bundlerMode)) {
      // Direct-serve: no bundler, so each entry's source is its own bundle.
      const writeStart = performance.now();
      const emit = async (entryName: string, code: string): Promise<void> => {
        const key = artifactKeyForEntry(entryName);
        await active.write(opfsPathForArtifactKey(key), code);
        emittedBundles.push(key);
      };
      await active.write(IMPORTMAP_OPFS_PATH, JSON.stringify(map));
      const primaryCode = files[entry] ?? "";
      await emit("app", primaryCode);
      if (primaryHtmlAlias !== null && primaryHtmlAlias !== "app") {
        await emit(primaryHtmlAlias, primaryCode);
      }
      for (const [key, val] of Object.entries(extraEntries)) {
        await emit(key, files[val] ?? "");
      }
      draft.writeMs = performance.now() - writeStart;
    } else {
      await active.remove(IMPORTMAP_OPFS_PATH);
      // Vite compat is a feature, not the default: an explicit
      // `viteCompat: false` skips `vite.config.ts` evaluation entirely —
      // silence, not warnings — while a missing `vent.config.ts` keeps
      // the legacy always-on behavior.
      const viteCompat = !hasVentConfig || vent.config.viteCompat !== false;
      const viteConfigText = `${files["vite.config.ts"] ?? ""}\u0000${files["vite.config.js"] ?? ""}`;
      const viteConfigId = configKeyFor(viteConfigText, state.lastViteReadSet);
      let vite: ViteConfigEvaluation;
      if (viteCompat) {
        try {
          vite = await readConfigEvaluation(
            state.viteConfigCache,
            viteConfigId,
            { files, map, mode: modeNow },
            "vite.config.ts evaluation",
          );
        } catch (error) {
          state.viteConfigCache.delete(viteConfigId);
          diagnostics.push({
            path: "vite.config.ts",
            severity: "error",
            code: "bundle-error",
            message: workerErrorMessage(error, "vite.config.ts evaluation"),
          });
          finishTimings();
          await active.write(
            DIAGNOSTICS_OPFS_PATH,
            JSON.stringify(diagnostics),
          );
          return;
        }
      } else {
        vite = {
          plugins: [],
          conditions: [],
          hotUpdateHooks: [],
          diagnostics: [],
          readFiles: [],
          snapshot: null,
        };
      }
      state.lastViteReadSet = vite.readFiles;
      viteHotUpdateHooks = vite.hotUpdateHooks;
      for (const diagnostic of vite.diagnostics) diagnostics.push(diagnostic);
      // Plugin closures read through their evaluation's VFS maps during the
      // app build: sync both maps with current bytes first, so
      // transform-time reads serve this rebuild's files instead of
      // eval-time bytes. Eval-time reads still bake into the closure —
      // those stay covered by the read-set cache key above.
      syncSnapshot(vent.snapshot, files);
      syncSnapshot(vite.snapshot, files);
      let bundled: Awaited<ReturnType<typeof bundleWorkspace>>;
      try {
        bundled = await withDeadline(
          bundleWorkspace({
            entries: { app: entry, ...extraEntries },
            files,
            blobs,
            map,
            plugins: [...vent.plugins, ...vite.plugins],
            fetch: registryFetch,
            env: state.bundleEnv(),
            // A memory host remounts rather than hot-applying (`tryHotApply`
            // returns false without worker-resident bytes), so the HMR artifact
            // compile has no consumer there.
            hmr: options.storage === "memory" ? "off" : "artifacts",
            engine: state.engineMode,
            ...(Object.keys(hostModules).length === 0
              ? {}
              : { virtualModules: hostModules }),
          }),
          `bundle ${entry}`,
          BUNDLE_DEADLINE_MS,
        );
      } catch (error) {
        diagnostics.push({
          path: entry,
          severity: "error",
          code: "bundle-error",
          message: workerErrorMessage(error, `bundle ${entry}`),
          remediation:
            "Reload the page; if it repeats, the workspace graph stalls the browser bundler (narrow the entry's import fan-out or pin smaller dependencies).",
        });
        finishTimings();
        await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
        return;
      }
      draft.bundleMs = bundled.timings.entryMs;
      draft.hmrMs = bundled.timings.hmrMs;
      state.lastResolvedEngine = bundled.engine;
      for (const diagnostic of bundled.diagnostics)
        diagnostics.push(diagnostic);
      hmrBoundaries = bundled.hmrBoundaries;
      hmrModulePaths = Object.keys(bundled.hmrArtifacts).map((name) =>
        name.startsWith("dist/_hmr/") && name.endsWith(".js")
          ? name.slice("dist/_hmr/".length, -".js".length)
          : name,
      );
      const writeStart = performance.now();
      for (const [name, code] of Object.entries(bundled.artifacts)) {
        await active.write(opfsPathForArtifactKey(name), code);
      }
      // HMR module artifacts ride their own namespace (`vent/dist/_hmr/`);
      // the update client imports them as module URLs, never the blob.
      for (const [name, code] of Object.entries(bundled.hmrArtifacts)) {
        await active.write(opfsPathForArtifactKey(name), code);
      }
      emittedBundles = Object.keys(bundled.artifacts);
      const primaryArtifact = bundled.artifacts[artifactKeyForEntry("app")];
      if (
        primaryArtifact !== undefined &&
        primaryHtmlAlias !== null &&
        primaryHtmlAlias !== "app"
      ) {
        const aliasKey = artifactKeyForEntry(primaryHtmlAlias);
        await active.write(opfsPathForArtifactKey(aliasKey), primaryArtifact);
        if (!emittedBundles.includes(aliasKey)) emittedBundles.push(aliasKey);
      }
      draft.writeMs = performance.now() - writeStart;
    }
    // Official `handleHotUpdate` hooks run after the boundary walk computes
    // its verdict. Vite semantics, three answers:
    // - `[]` suppresses the update for the plugin's modules (Vue/Svelte
    //   client runtimes take it from there via the hot prelude);
    // - a non-empty module list invalidates exactly those modules: the
    //   named paths drop from the boundary table, so the host walk verdict
    //   degrades to remount for them while untouched accepters still apply;
    // - anything else (or a throw, captured as a diagnostic) falls through
    //   to the vent walk verdict.
    let hmrSuppressed = false;
    if (changedPath !== undefined) {
      const hotHooks = [...vent.hotUpdateHooks, ...viteHotUpdateHooks];
      // Paths whose boundary exists only in compiled output (SFC blocks,
      // Refresh footers, plugin.transform appends) are Vent-owned: the
      // codegen'd accept callback already decides rerender/reload/refresh,
      // and the child runs Vent's HMR client, not vite/client — so an
      // official hook's invalidation (remount) or suppression (stale child,
      // nothing consumes its custom events) can only degrade the update.
      // In Vite these invalidations re-run the module pipeline; here the
      // vent walk does exactly that, so owned paths keep their boundary.
      const sourceBoundaries = detectHmrBoundaries(files);
      const ventOwned =
        hmrBoundaries !== undefined &&
        hmrBoundaries[changedPath] !== undefined &&
        sourceBoundaries[changedPath] === undefined;
      const resolveHookUrl = (url: string): string | null => {
        const bare = url.split("?")[0] ?? url;
        const trimmed = bare.startsWith("/") ? bare.slice(1) : bare;
        if (hmrModulePaths.includes(trimmed) || files[trimmed] !== undefined) {
          return trimmed;
        }
        return null;
      };
      for (const hook of hotHooks) {
        try {
          const out: unknown = await hook({
            file: changedPath,
            // Module nodes carry the shape official hooks read: `url`
            // plus an (empty) `importers` set — vue's hook spreads
            // `mainModule.importers` for template-only edits, and a
            // missing set would throw a spurious `plugin-warning`.
            // `read` answers the updated file content from the
            // post-edit file map, exactly what Vite's `read` returns.
            modules: [{ url: changedPath, importers: new Set() }],
            read: async (): Promise<string> => files[changedPath] ?? "",
            server: {
              ws: {
                send: (payload: Record<string, unknown>): void => {
                  customHmrEvents.push(payload);
                },
              },
              moduleGraph: {
                // Minimal faithful emulation: resolve the URL to a workspace
                // path (strip query, match compiled HMR paths then raw
                // files) and answer `{ url }` like Vite's module node, or
                // `null` when unknown. Official vue/svelte hooks read only
                // this shape; anything deeper falls through to the vent walk
                // as a `plugin-warning` diagnostic (remount stays correct).
                getModuleByUrl: async (
                  url: string,
                ): Promise<{ readonly url: string } | null> => {
                  const resolved = resolveHookUrl(url);
                  return resolved === null ? null : { url: resolved };
                },
              },
            },
          });
          hmrSuppressed = true;
          if (
            Array.isArray(out) &&
            out.length > 0 &&
            hmrBoundaries !== undefined
          ) {
            const invalidated = new Set<string>();
            for (const item of out) {
              if (!isObjectRecord(item)) continue;
              const url: unknown = item["url"];
              if (typeof url !== "string") continue;
              const resolved = resolveHookUrl(url);
              if (resolved === null) continue;
              // Vent-owned paths keep their codegen'd boundary (above).
              if (resolved === changedPath && ventOwned) continue;
              invalidated.add(resolved);
            }
            if (invalidated.size > 0) {
              const next: HmrBoundaries = {};
              for (const [path, boundary] of Object.entries(hmrBoundaries)) {
                if (!invalidated.has(path)) next[path] = boundary;
              }
              hmrBoundaries = next;
            }
          }
        } catch (error) {
          diagnostics.push({
            path: changedPath,
            severity: "warn",
            code: "plugin-warning",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    // Build work ends here: the broadcast below waits on the service worker
    // and must not inflate the rebuild numbers.
    await state.runWorkspaceAnalyzers(active, files);
    finishTimings();
    await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
    state.notifyDiagnostics();
    if (
      notify &&
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator
    ) {
      // `serviceWorker.ready` never settles without a registration; race a
      // timeout so an unregistered SW cannot hang the boot.
      const registration = await Promise.race([
        navigator.serviceWorker.ready.catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      registration?.active?.postMessage({
        kind: "vent-bundle-updated",
        stamp: (state.hmrSequence += 1),
        bundles: emittedBundles,
        workspaceId,
        // Additive HMR fields (old listeners ignore them): the write that
        // triggered this rebuild plus the accept-boundary table, so the
        // child can hot-apply instead of remounting.
        ...(changedPath === undefined ? {} : { changedPath }),
        ...(hmrBoundaries === undefined ? {} : { boundaries: hmrBoundaries }),
        ...(hmrSuppressed ? { hmrSuppressed: true } : {}),
        ...(customHmrEvents.length === 0
          ? {}
          : { hmrCustomEvents: customHmrEvents }),
      });
    }
  };
  return { rebuild, runRebuild };
}
