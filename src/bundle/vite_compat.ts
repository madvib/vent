// packages/vent/src/bundle/vite_compat.ts — running official Vite plugins in
// the browser document realm.
//
// Official framework plugins (`vite-plugin-solid`, `@vitejs/plugin-vue`,
// `@sveltejs/vite-plugin-svelte`) are Rollup plugins with two extra lifecycle
// hooks: `config` (contribute to the resolved config, e.g. extra resolve
// conditions) and `configResolved` (initialize compiler options from it).
// `@rolldown/browser` never calls those hooks — there is no Vite — so this
// module runs them before `rolldown()` does, with the minimal resolved config
// a compiler plugin reads: root, mode, command, conditions, define, logger.

import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import type { Diagnostic } from "./compatibility.ts";
import { fieldOf, hasHookHandler, hookHandler } from "./vite_compat_guards.ts";
import {
  isPluginLike,
  orderOf,
  runConfigHook,
  wrapTransform,
} from "./vite_compat_run.ts";

export interface VitePluginLike extends RolldownPlugin {
  readonly enforce?: "pre" | "post";
  readonly config?: (
    config: Record<string, unknown>,
    env: {
      readonly mode: "development" | "production";
      readonly command: "serve" | "build";
    },
  ) => unknown;
  readonly configResolved?: (config: {
    readonly root: string;
    readonly base: string;
    readonly mode: "development" | "production";
    readonly command: "serve" | "build";
    readonly isProduction: boolean;
    readonly build: { readonly ssr: boolean };
    readonly resolve: { readonly conditions: ReadonlyArray<string> };
    readonly define: Record<string, unknown>;
    readonly plugins: ReadonlyArray<unknown>;
    readonly optimizeDeps: Record<string, unknown>;
    readonly logger: {
      readonly info: (msg: string) => void;
      readonly warn: (msg: string) => void;
      readonly error: (msg: string) => void;
    };
  }) => unknown;
  readonly configureServer?: unknown;
  readonly configurePreviewServer?: unknown;
  readonly handleHotUpdate?: HotUpdateHook | { readonly handler?: unknown };
  readonly transformIndexHtml?: unknown;
}

/** Minimal `vite` HMR context: `file` + a hot-channel stub. Grows only when
 * a real plugin's throw names a missing field (each omission surfaces as
 * `plugin-warning` with the field in the message — that diagnostic is the
 * work queue). `server.config`, `server.pluginContainer`, and HMR channel
 * `on()` are non-goals until a warning demands them. */
export interface HotUpdateContext {
  readonly file: string;
  readonly modules: ReadonlyArray<{
    readonly url: string;
    readonly importers: ReadonlySet<{ readonly url: string }>;
  }>;
  readonly read: () => Promise<string>;
  readonly server: {
    readonly ws: { readonly send: (payload: Record<string, unknown>) => void };
    readonly moduleGraph: {
      readonly getModuleByUrl: (
        url: string,
      ) => Promise<{ readonly url: string } | null>;
    };
  };
}

export type HotUpdateHook = (this: unknown, ctx: HotUpdateContext) => unknown;

export async function prepareVitePlugins(
  rawPlugins: ReadonlyArray<unknown>,
  mode: "development" | "production",
  diagnostics: Array<Diagnostic>,
): Promise<{
  readonly plugins: ReadonlyArray<RolldownPlugin>;
  readonly conditions: ReadonlyArray<string>;
  readonly hotUpdateHooks: ReadonlyArray<HotUpdateHook>;
}> {
  // Flatten one level: framework entries return arrays ([pre, main, post]).
  const flat: Array<VitePluginLike> = [];
  for (const entry of rawPlugins) {
    if (Array.isArray(entry)) {
      for (const inner of entry) {
        if (isPluginLike(inner)) flat.push(inner);
      }
    } else if (isPluginLike(entry)) {
      flat.push(entry);
    }
  }
  flat.sort((a, b) => orderOf(a) - orderOf(b));

  const config: Record<string, unknown> = {
    root: "/",
    base: "/",
    mode,
    command: "build",
  };
  const conditions: Array<string> = [];
  const kept: Array<VitePluginLike> = [];
  for (const plugin of flat) {
    const hasBundlerHooks =
      hasHookHandler(plugin.transform) ||
      hasHookHandler(plugin.resolveId) ||
      hasHookHandler(plugin.load);
    const hasConfigHooks =
      hasHookHandler(plugin.config) || hasHookHandler(plugin.configResolved);
    const hasHotHook = hasHookHandler(plugin.handleHotUpdate);
    const serverHooks: Array<string> = [];
    const configureServer: unknown = fieldOf(plugin, "configureServer");
    if (typeof configureServer === "function") {
      serverHooks.push("configureServer");
    }
    const configurePreviewServer: unknown = fieldOf(
      plugin,
      "configurePreviewServer",
    );
    if (typeof configurePreviewServer === "function") {
      serverHooks.push("configurePreviewServer");
    }
    // `handleHotUpdate` is honored (see `runHotUpdateHooks`): official
    // framework plugins decide per-file whether their client runtime takes
    // the update. Only genuinely server-side hooks stay refused.
    const transformIndexHtml: unknown = fieldOf(plugin, "transformIndexHtml");
    if (
      typeof transformIndexHtml === "function" ||
      (typeof transformIndexHtml === "object" && transformIndexHtml !== null)
    ) {
      serverHooks.push("transformIndexHtml");
    }
    const name =
      typeof plugin.name === "string" ? plugin.name : "unknown-plugin";
    if (!hasBundlerHooks && !hasConfigHooks && !hasHotHook) {
      diagnostics.push({
        path: "vite.config.ts",
        severity: "warn",
        code: "unsupported-server-plugin",
        message: `${name} only handles dev-server hooks (${serverHooks.join("/") || "configureServer"}) and was skipped.`,
        remediation:
          "Browser builds use the plugin's resolve/load/transform hooks only; remove server-only plugins from vite.config.ts.",
      });
      continue;
    }
    if (serverHooks.length > 0) {
      diagnostics.push({
        path: "vite.config.ts",
        severity: "warn",
        code: "unsupported-server-plugin",
        message: `${name} runs its build hooks in the browser, but its dev-server hooks (${serverHooks.join(", ")}) are ignored.`,
        remediation:
          "Verify plugin behavior with a workspace test; browser builds execute config/resolveId/load/transform hooks only.",
      });
    }
    for (const contributed of await runConfigHook(plugin, config, mode)) {
      if (!conditions.includes(contributed)) conditions.push(contributed);
    }
    kept.push(plugin);
  }

  const logger = {
    info: (_msg: string): void => undefined,
    warn: (msg: string): void => {
      diagnostics.push({
        path: "vite.config.ts",
        severity: "warn",
        code: "plugin-warning",
        message: msg,
      });
    },
    error: (msg: string): void => {
      diagnostics.push({
        path: "vite.config.ts",
        severity: "error",
        code: "plugin-warning",
        message: msg,
      });
    },
  };
  for (const plugin of kept) {
    const resolved = hookHandler(plugin.configResolved);
    if (typeof resolved !== "function") continue;
    // Called on the plugin object: post-hoc `plugin.transform.filter = …`
    // assignments in `configResolved` must land on the same object the
    // wrapped hooks read their live filters from.
    await resolved.call(plugin, {
      root: "/",
      base: "/",
      mode,
      command: "build",
      isProduction: mode === "production",
      build: { ssr: false },
      resolve: { conditions },
      define: {},
      plugins: kept,
      optimizeDeps: {},
      logger,
    });
  }
  return {
    plugins: kept.map(wrapTransform),
    conditions,
    hotUpdateHooks: kept
      .map((plugin) => hookHandler(plugin.handleHotUpdate))
      .filter((hook): hook is HotUpdateHook => typeof hook === "function"),
  };
}
