// packages/vent/src/page/client_state.ts — mutable session state for the page client.
//
// Extracted from client.ts without behavior change: the ventClient closure's
// fields live here, and its small closures are exposed as state methods so
import { createConfigCache, type ConfigCache } from "../bundle/config_cache.ts";

import type { Hono } from "hono";
import {
  loadVentConfig,
  loadViteConfigPlugins,
  type BundleEngine,
  type BundlerMode,
  type ResolvedEngine,
  type VentConfigEvaluation,
  type ViteConfigEvaluation,
} from "../bundle/bundle.ts";
import type { BundleEnv } from "../bundle/env_plugin.ts";
import type { Diagnostic } from "../bundle/compatibility.ts";
import type { WorkspaceAnalyzer } from "../bundle/vent_config.ts";
import { isWorkspaceSourcePath, type OpfsStore } from "../opfs/opfs.ts";
import type { ImportMap } from "../resolve/mod.ts";
import { fetchTextWithTimeout } from "./registry_cache.ts";
import { probeMapWithCustomEntries } from "./client_shared.ts";
import type {
  ConfigInputs,
  RebuildTimings,
  TaskState,
  VentClientOptions,
  VentPageClient,
} from "./client_types.ts";

export interface ClientState {
  readonly options: VentClientOptions;
  readonly workspaceId: string;
  store: OpfsStore | null;
  mode: "development" | "production";
  bundlerMode: BundlerMode;
  engineMode: BundleEngine;
  lastResolvedEngine: ResolvedEngine | null;
  readonly diagnostics: Array<Diagnostic>;
  rebuildGeneration: number;
  readonly registeredAnalyzers: Map<string, WorkspaceAnalyzer>;
  configAnalyzers: ReadonlyArray<WorkspaceAnalyzer>;
  readonly diagListeners: Set<(diagnostics: ReadonlyArray<Diagnostic>) => void>;
  readonly tasks: Map<string, TaskState>;
  nextTask: number;
  readonly registryFetch: (url: string) => Promise<string>;
  readonly hostModules: Readonly<Record<string, string>>;
  hmrSequence: number;
  rebuildTail: Promise<void>;
  lastTimings: RebuildTimings | null;
  opsApp: Hono | null;
  lastVentReadSet: ReadonlyArray<string>;
  readonly ventConfigCache: ConfigCache<VentConfigEvaluation, ConfigInputs>;
  readonly viteConfigCache: ConfigCache<ViteConfigEvaluation, ConfigInputs>;
  lastViteReadSet: ReadonlyArray<string>;
  client: VentPageClient | null;
  requireStore(): OpfsStore;
  bundleEnv(): BundleEnv;
  notifyDiagnostics(): void;
  activeAnalyzers(): ReadonlyArray<WorkspaceAnalyzer>;
  applyDiagReplace(
    replace:
      | { readonly source: string; readonly path?: string | undefined }
      | undefined,
  ): void;
  runWorkspaceAnalyzers(
    active: OpfsStore,
    files: Readonly<Record<string, string>>,
    target?: { readonly path: string; readonly text: string },
  ): Promise<ReadonlyArray<Diagnostic>>;
  withCustomMap(active: OpfsStore, map: ImportMap): Promise<ImportMap>;
}

export function createClientState(options: VentClientOptions): ClientState {
  let store: OpfsStore | null = null;
  let mode: "development" | "production" = options.mode ?? "development";
  const rawBundlerParam =
    typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("bundler")
      : null;
  let bundlerMode: BundlerMode =
    rawBundlerParam === "off" ||
    rawBundlerParam === "lazy" ||
    rawBundlerParam === "eager"
      ? rawBundlerParam
      : (options.bundler ?? "lazy");
  const rawEngineParam =
    typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("engine")
      : null;
  let engineMode: BundleEngine =
    rawEngineParam === "rolldown" ||
    rawEngineParam === "lite" ||
    rawEngineParam === "auto"
      ? rawEngineParam
      : (options.engine ?? "auto");
  let lastResolvedEngine: ResolvedEngine | null = null;
  const workspaceId =
    options.workspaceId ??
    (typeof location !== "undefined"
      ? (new URLSearchParams(location.search).get("id") ?? "")
      : "");
  const diagnostics: Array<Diagnostic> = [];
  // Ingress generations: console-reported child faults tag the rebuild
  // whose bundle they ran against; the next rebuild's clear purges them
  // along with its own, so a stale child's errors never outlive the
  // mount that replaced it. Untagged ingress (older hosts) behaves as
  // current-generation.
  let rebuildGeneration = 0;
  const registeredAnalyzers = new Map<string, WorkspaceAnalyzer>();
  let configAnalyzers: ReadonlyArray<WorkspaceAnalyzer> = [];
  const diagListeners = new Set<(diags: ReadonlyArray<Diagnostic>) => void>();
  const notifyDiagnostics = (): void => {
    const snap = [...diagnostics];
    for (const listener of diagListeners) {
      try {
        listener(snap);
      } catch {
        /* listener fault stays isolated */
      }
    }
  };
  const activeAnalyzers = (): ReadonlyArray<WorkspaceAnalyzer> => {
    const byName = new Map<string, WorkspaceAnalyzer>();
    for (const analyzer of configAnalyzers) byName.set(analyzer.name, analyzer);
    for (const analyzer of registeredAnalyzers.values())
      byName.set(analyzer.name, analyzer);
    return [...byName.values()];
  };
  const applyDiagReplace = (
    replace:
      | { readonly source: string; readonly path?: string | undefined }
      | undefined,
  ): void => {
    if (replace === undefined) return;
    for (let i = diagnostics.length - 1; i >= 0; i -= 1) {
      const d = diagnostics[i];
      if (d === undefined || d.source !== replace.source) continue;
      if (replace.path !== undefined && d.path !== replace.path) continue;
      diagnostics.splice(i, 1);
    }
  };
  const runWorkspaceAnalyzers = async (
    active: OpfsStore,
    files: Readonly<Record<string, string>>,
    target?: { readonly path: string; readonly text: string },
  ): Promise<ReadonlyArray<Diagnostic>> => {
    const analyzers = activeAnalyzers();
    if (analyzers.length === 0) return [];
    const paths = Object.keys(files)
      .filter((p) => isWorkspaceSourcePath(p))
      .sort();
    const listCommittedPaths = async (): Promise<readonly string[]> => [];
    const readCommittedText = async (
      _p: string,
    ): Promise<string | undefined> => undefined;
    const collected: Array<Diagnostic> = [];
    for (const analyzer of analyzers) {
      try {
        const found = await analyzer.analyze({
          ...(target === undefined ? {} : { path: target.path }),
          listPaths: async () =>
            target !== undefined && !paths.includes(target.path)
              ? [...paths, target.path].sort()
              : paths,
          readText: async (p: string) => {
            if (target !== undefined && p === target.path) return target.text;
            if (files[p] !== undefined) return files[p];
            const r = await active.readText(p);
            return r.ok ? r.value : undefined;
          },
          listCommittedPaths,
          readCommittedText,
        });
        const tagged = found.map((d) => ({
          ...d,
          path: d.path || target?.path || "",
          source: d.source ?? analyzer.name,
        }));
        applyDiagReplace({
          source: analyzer.name,
          ...(target === undefined ? {} : { path: target.path }),
        });
        for (const d of tagged) {
          diagnostics.push(d);
          collected.push(d);
        }
      } catch {
        /* analyzer failure does not abort rebuild or other analyzers */
      }
    }
    return collected;
  };
  const tasks = new Map<string, TaskState>();
  let nextTask = 0;
  const registryFetch = options.fetch ?? fetchTextWithTimeout;
  /** Host-injected runtime modules, keyed by bare specifier. */
  const hostModules: Readonly<Record<string, string>> =
    options.virtualModules ?? {};

  const bundleEnv = (): BundleEnv => {
    const envCfg = options.env ?? globalThis.__ventEnv;
    return {
      mode,
      values: envCfg?.values ?? {},
      ...(envCfg?.expose === undefined ? {} : { expose: envCfg.expose }),
      ...(envCfg?.secrets === undefined ? {} : { secrets: envCfg.secrets }),
    };
  };

  const requireStore = (): OpfsStore => {
    if (store === null) throw new Error("vent client is not ready");
    return store;
  };

  // Probes see the registry map plus host-pinned entries; see
  // `probeMapWithCustomEntries`.
  const withCustomMap = (
    active: OpfsStore,
    map: ImportMap,
  ): Promise<ImportMap> => probeMapWithCustomEntries(active, map);

  // Rebuilds serialize: an edit landing mid-boot (or mid-rebuild) queues
  // behind the in-flight run instead of interleaving two bundlings, two
  // lock writes, and two broadcasts that converge on stale bytes.
  // Broadcast stamps are a monotonic per-client sequence, not wall-clock:
  // two rebuilds completing within one millisecond share `Date.now()`, and
  // the host drops the second as a duplicate (stale preview, cleared bar).
  let hmrSequence = 0;
  let rebuildTail: Promise<void> = Promise.resolve();
  let lastTimings: RebuildTimings | null = null;
  // The in-process ops app: rebuilt after every config evaluation with the
  // live client and the config's mounts. The SW forwards `/__vent/*` here;
  // until the first evaluation lands, there is no app and forwards wait.
  let opsApp: Hono | null = null;
  // Workspace files the last config evaluations read through the sandbox
  // VFS: the next rebuild's cache key covers exactly these, so a token-file
  // edit re-evaluates while an unrelated edit keeps the warm entry.
  let lastVentReadSet: ReadonlyArray<string> = [];
  let lastViteReadSet: ReadonlyArray<string> = [];
  // Config evaluation bundles the config and instantiates its plugins; the
  // cache keeps both across rebuilds whose config inputs did not change.
  const ventConfigCache = createConfigCache((input: ConfigInputs) =>
    loadVentConfig(input.files, input.map, registryFetch, input.mode),
  );
  const viteConfigCache = createConfigCache((input: ConfigInputs) =>
    loadViteConfigPlugins(input.files, input.map, registryFetch, input.mode),
  );
  let client: VentPageClient | null = null;
  return {
    options,
    workspaceId,
    get store(): OpfsStore | null {
      return store;
    },
    set store(next: OpfsStore | null) {
      store = next;
    },
    get mode(): "development" | "production" {
      return mode;
    },
    set mode(next: "development" | "production") {
      mode = next;
    },
    get bundlerMode(): BundlerMode {
      return bundlerMode;
    },
    set bundlerMode(next: BundlerMode) {
      bundlerMode = next;
    },
    get engineMode(): BundleEngine {
      return engineMode;
    },
    set engineMode(next: BundleEngine) {
      engineMode = next;
    },
    get lastResolvedEngine(): ResolvedEngine | null {
      return lastResolvedEngine;
    },
    set lastResolvedEngine(next: ResolvedEngine | null) {
      lastResolvedEngine = next;
    },
    diagnostics,
    get rebuildGeneration(): number {
      return rebuildGeneration;
    },
    set rebuildGeneration(next: number) {
      rebuildGeneration = next;
    },
    registeredAnalyzers,
    get configAnalyzers(): ReadonlyArray<WorkspaceAnalyzer> {
      return configAnalyzers;
    },
    set configAnalyzers(next: ReadonlyArray<WorkspaceAnalyzer>) {
      configAnalyzers = next;
    },
    diagListeners,
    tasks,
    get nextTask(): number {
      return nextTask;
    },
    set nextTask(next: number) {
      nextTask = next;
    },
    registryFetch,
    hostModules,
    get hmrSequence(): number {
      return hmrSequence;
    },
    set hmrSequence(next: number) {
      hmrSequence = next;
    },
    get rebuildTail(): Promise<void> {
      return rebuildTail;
    },
    set rebuildTail(next: Promise<void>) {
      rebuildTail = next;
    },
    get lastTimings(): RebuildTimings | null {
      return lastTimings;
    },
    set lastTimings(next: RebuildTimings | null) {
      lastTimings = next;
    },
    get opsApp(): Hono | null {
      return opsApp;
    },
    set opsApp(next: Hono | null) {
      opsApp = next;
    },
    get lastVentReadSet(): ReadonlyArray<string> {
      return lastVentReadSet;
    },
    set lastVentReadSet(next: ReadonlyArray<string>) {
      lastVentReadSet = next;
    },
    get lastViteReadSet(): ReadonlyArray<string> {
      return lastViteReadSet;
    },
    set lastViteReadSet(next: ReadonlyArray<string>) {
      lastViteReadSet = next;
    },
    ventConfigCache,
    viteConfigCache,
    get client(): VentPageClient | null {
      return client;
    },
    set client(next: VentPageClient | null) {
      client = next;
    },
    requireStore,
    bundleEnv,
    notifyDiagnostics,
    activeAnalyzers,
    applyDiagReplace,
    runWorkspaceAnalyzers,
    withCustomMap,
  };
}

export function requireClient(state: ClientState): VentPageClient {
  const client = state.client;
  if (client === null) throw new Error("vent client is not ready");
  return client;
}
