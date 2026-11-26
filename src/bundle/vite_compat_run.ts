import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import * as v from "valibot";
import {
  applyFn,
  fieldOf,
  hasHookHandler,
  hookHandler,
} from "./vite_compat_guards.ts";
import {
  WRAPPED_HOOK_KEYS,
  mapMaybePromise,
  withSfcModuleType,
  wrapLoadedCssResult,
  wrapResolvedCssId,
  PLUGIN_CSS_SUFFIX,
} from "./vite_compat_css.ts";
import type { VitePluginLike } from "./vite_compat.ts";

export function isPluginLike(value: unknown): value is VitePluginLike {
  if (typeof value !== "object" || value === null) return false;
  const transformIndexHtml: unknown = fieldOf(value, "transformIndexHtml");
  return (
    hasHookHandler(fieldOf(value, "transform")) ||
    hasHookHandler(fieldOf(value, "resolveId")) ||
    hasHookHandler(fieldOf(value, "load")) ||
    hasHookHandler(fieldOf(value, "config")) ||
    hasHookHandler(fieldOf(value, "configResolved")) ||
    typeof fieldOf(value, "configureServer") === "function" ||
    typeof fieldOf(value, "configurePreviewServer") === "function" ||
    typeof fieldOf(value, "handleHotUpdate") === "function" ||
    typeof transformIndexHtml === "function" ||
    (typeof transformIndexHtml === "object" && transformIndexHtml !== null)
  );
}

export function isWrappedPluginShape(value: unknown): value is RolldownPlugin {
  // `wrapTransform` strips Vite-only hooks (`config`, `configResolved`,
  // `enforce`) and wraps the bundler hooks it keeps, so a wrapped plugin is
  // often just `{ name }`. What must hold: every surviving `transform`,
  // `resolveId`, and `load` entry is a function or an object with a function
  // `handler` (Rolldown's `ObjectHook` shape).
  if (typeof value !== "object" || value === null) return false;
  for (const key of WRAPPED_HOOK_KEYS) {
    const entry: unknown = fieldOf(value, key);
    if (entry === undefined) continue;
    if (typeof entry === "function") continue;
    if (typeof entry !== "object" || entry === null) return false;
    if (typeof fieldOf(entry, "handler") !== "function") return false;
  }
  return true;
}

export const RolldownPluginSchema = v.custom<RolldownPlugin>((value) =>
  isWrappedPluginShape(value),
);

export function orderOf(plugin: VitePluginLike): number {
  if (plugin.enforce === "pre") return 0;
  if (plugin.enforce === "post") return 2;
  return 1;
}

export function conditionsOf(value: unknown): ReadonlyArray<string> {
  if (typeof value !== "object" || value === null) return [];
  const resolve: unknown = fieldOf(value, "resolve");
  if (typeof resolve !== "object" || resolve === null) return [];
  const conditions: unknown = fieldOf(resolve, "conditions");
  if (!Array.isArray(conditions)) return [];
  return conditions.filter(
    (condition): condition is string => typeof condition === "string",
  );
}

/**
 * Runs a plugin's `config` hook against the rolling config, collecting any
 * `resolve.conditions` it contributes (this is how `vite-plugin-solid` asks
 * for the `"solid"` export condition).
 */
export async function runConfigHook(
  plugin: VitePluginLike,
  config: Record<string, unknown>,
  mode: "development" | "production",
): Promise<ReadonlyArray<string>> {
  const hook = hookHandler(plugin.config);
  if (typeof hook !== "function") return [];
  const contributed: unknown = await hook.call(plugin, config, {
    mode,
    command: "build",
  });
  // A `config` hook may return a partial config to merge, or mutate in place;
  // either way the rolling config holds what the hook contributed.
  if (typeof contributed === "object" && contributed !== null) {
    Object.assign(config, contributed);
  }
  return conditionsOf(config);
}

/**
 * Proxies a Rolldown plugin context with the Vite surface official plugins
 * read: `environment.config` (client consumer, no SSR, no asset includes),
 * `getCombinedSourcemap` (null — no chained maps in one-shot builds), and
 * `getModuleInfo` (undefined — starters carry no `<style>` companions).
 */
export function vitePluginContext(host: unknown): unknown {
  if (
    host === null ||
    (typeof host !== "object" && typeof host !== "function")
  ) {
    return host;
  }
  return new Proxy<object>(host, {
    get(target, prop, receiver): unknown {
      if (prop === "environment") {
        return {
          config: {
            consumer: "client",
            isProduction: false,
            build: { ssr: false },
            assetsInclude: (): boolean => false,
          },
        };
      }
      if (prop === "getCombinedSourcemap") {
        return () => null;
      }
      if (prop === "getModuleInfo") {
        return () => undefined;
      }
      return fieldOf(target, prop, receiver);
    },
  });
}

/**
 * Wraps a compiler plugin's `transform` so TypeScript emitted from a `.vue`
 * or `.svelte` `lang="ts"` block (or any compiler output carrying type
 * syntax) parses: Rolldown keys module kind off the transform's `moduleType`,
 * not the file extension.
 */
export function wrapTransform(plugin: VitePluginLike): RolldownPlugin {
  const {
    enforce: _enforce,
    config: _config,
    configResolved: _resolved,
    ...rolldownHooks
  } = plugin;
  const out: Record<string, unknown> = { ...rolldownHooks };
  // Object-form hooks (`{ filter, handler }`) pass through with live
  // filters: Rolldown interprets the filter natively, and some plugins
  // (vite-plugin-svelte's `preprocess`) *require* filtering for
  // correctness — with no preprocessor configured its handler state stays
  // uninitialized and the never-match filter is the only thing keeping
  // the handler from running. Filters attach post-hoc in `configResolved`
  // (after adaptation runs), so the getter reads the raw hook's filter
  // at call time — snapshotting would freeze the pre-init `undefined`.
  // Only the handler is wrapped (Vite context proxy + SFC moduleType);
  // function-form hooks wrap directly.
  for (const key of WRAPPED_HOOK_KEYS) {
    const raw: unknown = fieldOf(plugin, key);
    if (raw === undefined) continue;
    const handler = hookHandler(raw);
    if (typeof handler !== "function") continue;
    const fn = handler;
    const wrapped = function (this: unknown, ...args: Array<unknown>): unknown {
      if (key === "resolveId") {
        const res: unknown = applyFn(fn, vitePluginContext(this), args);
        return mapMaybePromise(res, wrapResolvedCssId);
      }
      if (
        key === "load" &&
        typeof args[0] === "string" &&
        args[0].endsWith(PLUGIN_CSS_SUFFIX)
      ) {
        const origId = args[0].slice(0, -PLUGIN_CSS_SUFFIX.length);
        const res: unknown = applyFn(fn, vitePluginContext(this), [
          origId,
          ...args.slice(1),
        ]);
        return mapMaybePromise(res, (val) => wrapLoadedCssResult(val, origId));
      }
      return applyFn(fn, vitePluginContext(this), args);
    };
    if (typeof raw === "object" && raw !== null) {
      const hookObject: Record<string, unknown> = { handler: wrapped };
      Object.defineProperty(hookObject, "filter", {
        enumerable: true,
        get: () => fieldOf(raw, "filter"),
      });
      // Hook-level `order` ("pre"/"post") survives the wrap: Rolldown
      // sequences same-hook plugins by it (the svelte hot-update cache
      // transform must run post, after compile produced its output).
      const order: unknown = fieldOf(raw, "order");
      if (order === "pre" || order === "post") hookObject["order"] = order;
      out[key] = hookObject;
    } else {
      out[key] = wrapped;
    }
  }
  // SFC moduleType: TypeScript emitted from a `.vue` or `.svelte`
  // `lang="ts"` block (or any compiler output carrying type syntax)
  // parses only when the transform result carries `moduleType` —
  // Rolldown keys module kind off it, not the file extension.
  const transformWrapped: unknown = out["transform"];
  if (typeof transformWrapped === "function") {
    const fn = transformWrapped;
    out["transform"] = function (
      this: unknown,
      code: string,
      id: string,
    ): unknown {
      return withSfcModuleType(applyFn(fn, this, [code, id]), id);
    };
  } else if (
    typeof transformWrapped === "object" &&
    transformWrapped !== null &&
    typeof fieldOf(transformWrapped, "handler") === "function"
  ) {
    const handlerValue: unknown = fieldOf(transformWrapped, "handler");
    if (typeof handlerValue === "function") {
      const fn = handlerValue;
      const wrapped = function (
        this: unknown,
        code: string,
        id: string,
      ): unknown {
        return withSfcModuleType(applyFn(fn, this, [code, id]), id);
      };
      // Keep the live-filter getter: copying the value would freeze the
      // pre-`configResolved` `undefined` (see above).
      const hookObject: Record<string, unknown> = { handler: wrapped };
      Object.defineProperty(hookObject, "filter", {
        enumerable: true,
        get: () => fieldOf(transformWrapped, "filter"),
      });
      out["transform"] = hookObject;
    }
  }
  return v.parse(RolldownPluginSchema, out);
}
