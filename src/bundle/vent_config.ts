// packages/vent/src/bundle/vent_config.ts — the first-class Vent workspace config.
//
// `vent.config.ts` is the primary config: native Rolldown plugins (no
// lifecycle adaptation), entry overrides, and provider/condition selection.
// `vent.json` (provider + entries) stays a fallback for workspaces without a
// config file; `vite.config.ts` is a compatibility feature, evaluated only
// when no `vent.config.ts` exists or `viteCompat` is not `false`.
import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import type { Hono } from "hono";
import type { Diagnostic } from "./compatibility.ts";

export interface WorkspaceAnalyzerContext {
  readonly path?: string;
  readonly readText: (path: string) => Promise<string | undefined>;
  readonly listPaths: () => Promise<readonly string[]>;
  readonly readCommittedText?: (path: string) => Promise<string | undefined>;
  readonly listCommittedPaths?: () => Promise<readonly string[]>;
}

export interface WorkspaceAnalyzer {
  readonly name: string;
  analyze(input: WorkspaceAnalyzerContext): Promise<readonly Diagnostic[]>;
}

export interface VentConfig {
  readonly plugins?: ReadonlyArray<RolldownPlugin>;
  readonly analyzers?: ReadonlyArray<WorkspaceAnalyzer>;
  readonly entries?: Readonly<Record<string, string>>;
  readonly provider?: "esm.sh" | "jspm.io";
  readonly conditions?: ReadonlyArray<string>;
  readonly viteCompat?: boolean;
  // First-class server routes: each mount registers routes or middleware
  // on the ops app with full paths. Survives `normalizeVentConfig` as
  // functions; non-functions drop silently (same guard as plugins).
  readonly server?: {
    readonly mount?: ReadonlyArray<(app: Hono) => void>;
  };
}

export function defineVentConfig(config: VentConfig): VentConfig {
  return config;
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

function isRolldownPlugin(value: unknown): value is RolldownPlugin {
  if (typeof value !== "object" || value === null) return false;
  if (typeof fieldOf(value, "name") === "string") return true;
  return (
    typeof fieldOf(value, "transform") === "function" ||
    typeof fieldOf(value, "resolveId") === "function" ||
    typeof fieldOf(value, "load") === "function"
  );
}

function isWorkspaceAnalyzer(value: unknown): value is WorkspaceAnalyzer {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof fieldOf(value, "name") === "string" &&
    typeof fieldOf(value, "analyze") === "function"
  );
}

export function normalizeVentConfig(raw: unknown): VentConfig {
  if (typeof raw !== "object" || raw === null) return {};
  const config: {
    plugins?: ReadonlyArray<RolldownPlugin>;
    analyzers?: ReadonlyArray<WorkspaceAnalyzer>;
    entries?: Readonly<Record<string, string>>;
    provider?: "esm.sh" | "jspm.io";
    conditions?: ReadonlyArray<string>;
    viteCompat?: boolean;
    server?: { readonly mount?: ReadonlyArray<(app: Hono) => void> };
  } = {};
  const plugins: unknown = fieldOf(raw, "plugins");
  if (Array.isArray(plugins)) {
    // Framework entries return arrays (`svelte()` yields 10 plugins):
    // flatten one level (Vite semantics) before the plugin guard, which
    // would otherwise drop the array itself as "not a plugin".
    const flat: Array<unknown> = [];
    for (const entry of plugins) {
      if (Array.isArray(entry)) flat.push(...entry);
      else flat.push(entry);
    }
    config.plugins = flat.filter(isRolldownPlugin);
  }
  const analyzers: unknown = fieldOf(raw, "analyzers");
  if (Array.isArray(analyzers)) {
    config.analyzers = analyzers.filter(isWorkspaceAnalyzer);
  }
  const entries: unknown = fieldOf(raw, "entries");
  if (
    typeof entries === "object" &&
    entries !== null &&
    !Array.isArray(entries)
  ) {
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value === "string") clean[key] = value;
    }
    config.entries = clean;
  }
  const provider: unknown = fieldOf(raw, "provider");
  if (provider === "esm.sh" || provider === "jspm.io") {
    config.provider = provider;
  }
  const conditions: unknown = fieldOf(raw, "conditions");
  if (
    Array.isArray(conditions) &&
    conditions.every((item): item is string => typeof item === "string")
  ) {
    config.conditions = [...conditions];
  }
  const viteCompat: unknown = fieldOf(raw, "viteCompat");
  if (typeof viteCompat === "boolean") config.viteCompat = viteCompat;
  const server: unknown = fieldOf(raw, "server");
  if (typeof server === "object" && server !== null) {
    const mount: unknown = fieldOf(server, "mount");
    if (Array.isArray(mount)) {
      const fns = mount.filter(
        (entry): entry is (app: Hono) => void => typeof entry === "function",
      );
      config.server = { mount: fns };
    }
  }
  return config;
}
