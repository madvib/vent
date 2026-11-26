// packages/vent/src/page/browser_registry.ts — the browser Registry over a JSPM generator.
//
// Extracted from resolve.ts without behavior change.

import type {
  Discovery,
  ImportMap,
  Registry,
  ResolveResult,
} from "../resolve/mod.ts";
import { parseSpec, pinsFromMap } from "../resolve/mod.ts";
import { manifestDependencySpecs } from "../resolve/manifest.ts";
import { classifySpecifier } from "../bundle/compatibility.ts";
import { cachedRegistryFetch, fetchTextWithTimeout } from "./registry_cache.ts";
import {
  classifyProviderError,
  mapManifestFallback,
  manifestBase,
} from "./registry_fallback.ts";
import {
  buildScopedProviders,
  type ScopedRegistries,
} from "./scoped_providers.ts";

function isDiscovery(value: unknown): value is Discovery {
  return (
    typeof value === "object" &&
    value !== null &&
    "pins" in value &&
    "map" in value &&
    "missing" in value &&
    "errors" in value
  );
}

function completeMap(map: {
  readonly imports?: Readonly<Record<string, string>>;
  readonly scopes?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}): ImportMap {
  return map.scopes === undefined
    ? { imports: map.imports ?? {} }
    : { imports: map.imports ?? {}, scopes: map.scopes };
}
const DISCOVERY_CACHE_NAME = "vent-resolve-v1";
const discoveryMemoryCache = new Map<string, Discovery>();
const CONFIG_ONLY_VITE_PLUGINS: Readonly<Record<string, true>> = {
  "vite-plugin-solid": true,
  "@vitejs/plugin-vue": true,
  "@sveltejs/vite-plugin-svelte": true,
  "@vitejs/plugin-react": true,
};
/**
 * Creates the browser `Registry` over a JSPM generator pinned to the
 * browser + module conditions plus any framework conditions (`solid`).
 *
 * `vite` and `lightningcss` are never traced: `vite` is a build-time tool
 * the config bundler stubs with a virtual module (the real package drags
 * native-only transitive deps no browser resolves), and `lightningcss` is a
 * native binding. `postcss` is never traced either: its esm.sh graph
 * rewrites `node:fs` to `/node/fs.mjs`, which classifies to a `vent://vfs`
 * URL; the bundler serves the VFS only for direct specifiers, so tracing
 * it fails the whole install with UNLOADABLE_DEPENDENCY. Workspace code
 * importing any of these surfaces a `resolve-error` instead of poisoning
 * the whole graph's discovery.
 */
export function createBrowserRegistry(
  provider: "esm.sh" | "jspm.io",
  extraConditions: ReadonlyArray<string> = [],
  scopedRegistries?: ScopedRegistries | undefined,
): Registry {
  const scopedConfig = buildScopedProviders(scopedRegistries);
  return {
    discover: async (
      specs: ReadonlyArray<string>,
    ): Promise<ResolveResult<Discovery>> => {
      if (specs.length === 0) {
        return {
          ok: true,
          value: { pins: {}, map: { imports: {} }, missing: [], errors: {} },
        };
      }
      const skipConfigPlugins =
        typeof globalThis.crossOriginIsolated === "boolean" &&
        !globalThis.crossOriginIsolated;
      const canCacheDiscovery = !specs.some(
        (s) => s.includes("http://") || s.includes("https://"),
      );
      const discoveryKey = `https://vent-resolve.local/?key=${encodeURIComponent(
        JSON.stringify({
          v: 1,
          provider,
          cond: [...extraConditions].sort(),
          scoped: scopedRegistries ?? null,
          skipConfigPlugins,
          specs: [...specs].sort(),
        }),
      )}`;
      if (canCacheDiscovery) {
        const memDiscovery = discoveryMemoryCache.get(discoveryKey);
        if (memDiscovery !== undefined) {
          return { ok: true, value: memDiscovery };
        }
        if (typeof caches !== "undefined") {
          try {
            const cache = await caches.open(DISCOVERY_CACHE_NAME);
            const hit = await cache.match(discoveryKey);
            if (hit !== undefined) {
              const cached: unknown = await hit.json();
              if (isDiscovery(cached)) {
                discoveryMemoryCache.set(discoveryKey, cached);
                return { ok: true, value: cached };
              }
            }
          } catch {
            /* CacheStorage unavailable */
          }
        }
      }

      // Lazy-loaded so `@jspm/generator` stays out of the initial host chunk
      // (enforced by `packages/embed/tests/bundle.test.ts`).
      const { Generator, setFetch } = await import("@jspm/generator");
      // Bound and cache the generator's own fetches: `install` traces builds
      // over the network and its hang would otherwise stall `ready` with no
      // diagnostic. Page-global by JSPM's design; rebuilds serialize so one
      // registry is ever live.
      setFetch((url: string, init: RequestInit): Promise<Response> =>
        cachedRegistryFetch(url, init),
      );

      const ignoreList = [
        "vite",
        "lightningcss",
        "postcss",
        ...(skipConfigPlugins ? Object.keys(CONFIG_ONLY_VITE_PLUGINS) : []),
      ];
      const generator = new Generator({
        defaultProvider: provider,
        env: ["browser", "module", ...extraConditions],
        ignore: ignoreList,
        baseUrl: "about:blank",
        fetchRetries: 0,
        ...(scopedConfig === null
          ? {}
          : {
              providers: scopedConfig.providers,
              customProviders: scopedConfig.customProviders,
            }),
      });
      const missing: Array<string> = [];
      const installErrors: Record<string, string> = {};
      // Cross-provider fallback maps: imports + scopes from fresh-generator
      // retries, merged beside the primary map at return time.
      const fallbackImports: Record<string, string> = {};
      const fallbackScopes: Record<string, Record<string, string>> = {};
      const skippedPluginPins: Record<
        string,
        { version: string; deps: Record<string, string> }
      > = {};
      // Manifest edges for manifest-fallback pins (below): the generator
      // never traced them, so the transitive loop cannot see their deps.
      const fallbackManifestDeps = new Map<string, Array<string>>();
      // Manifest-fallback packages' own deps, installed with the transitive
      // batch below (their traces are clean; only the parent diverged).
      const fallbackNeeded = new Set<string>();
      const seen = new Set(specs);
      const extraTargets: Array<string> = [];
      if (
        specs.some(
          (spec) =>
            parseSpec(spec).name === "vue" ||
            parseSpec(spec).name === "@vitejs/plugin-vue",
        )
      ) {
        extraTargets.push("vue/compiler-sfc");
      }
      if (specs.some((spec) => parseSpec(spec).name === "solid-js")) {
        extraTargets.push("solid-js/web");
      }

      const installTargets: Array<string> = [];
      for (const spec of [...specs, ...extraTargets]) {
        const parsed = parseSpec(spec);
        if (
          skipConfigPlugins &&
          CONFIG_ONLY_VITE_PLUGINS[parsed.name] === true
        ) {
          const rawRange = parsed.range ?? "0.0.0";
          const cleanVersion = rawRange.replace(/^[\^~>=<]+/, "") || "0.0.0";
          skippedPluginPins[parsed.name] = { version: cleanVersion, deps: {} };
          continue;
        }
        const verdict = classifySpecifier(parsed.name, "package.json");
        if (
          verdict.kind === "refused" &&
          verdict.diagnostic.code === "unsupported-native-addon"
        ) {
          if (extraTargets.includes(spec)) continue;
          missing.push(spec);
          installErrors[spec] = verdict.diagnostic.message;
          continue;
        }
        installTargets.push(spec);
      }

      let batchSucceeded = false;
      if (installTargets.length > 1) {
        try {
          await generator.install(installTargets.map((target) => ({ target })));
          batchSucceeded = true;
        } catch {
          /* fall back to per-target install and cross-provider retry */
        }
      }
      if (!batchSucceeded) {
        for (const spec of installTargets) {
          try {
            await generator.install({ target: spec });
          } catch (error) {
            if (extraTargets.includes(spec)) continue;
            const classified = classifyProviderError(
              spec,
              error instanceof Error ? error.message : String(error),
            );
            // Fallback attempts record their outcomes into the standing
            // error: a silent fallback chain (provider fault, then probe
            // fault) is otherwise indistinguishable from a single fault.
            let fallbackNote = "";
            if (classified.code === "resolve-subpath") {
              try {
                const fallback = new Generator({
                  defaultProvider: provider === "esm.sh" ? "jspm.io" : "esm.sh",
                  env: ["browser", "module", ...extraConditions],
                  ignore: ignoreList,
                  baseUrl: "about:blank",
                  fetchRetries: 0,
                  ...(scopedConfig === null
                    ? {}
                    : {
                        providers: scopedConfig.providers,
                        customProviders: scopedConfig.customProviders,
                      }),
                });
                await fallback.install({ target: spec });
                const fallbackMap = fallback.getMap();
                for (const [key, value] of Object.entries(
                  fallbackMap.imports ?? {},
                )) {
                  if (
                    typeof value === "string" &&
                    fallbackImports[key] === undefined
                  ) {
                    fallbackImports[key] = value;
                  }
                }
                for (const [scope, entries] of Object.entries(
                  fallbackMap.scopes ?? {},
                )) {
                  if (entries === undefined) continue;
                  const target = fallbackScopes[scope] ?? {};
                  fallbackScopes[scope] = target;
                  for (const [key, value] of Object.entries(entries)) {
                    if (
                      typeof value === "string" &&
                      target[key] === undefined
                    ) {
                      target[key] = value;
                    }
                  }
                }
                continue;
              } catch (fallbackError: unknown) {
                fallbackNote = `; fallback: ${(fallbackError instanceof Error ? fallbackError.message : String(fallbackError)).slice(0, 160)}`;
                // Both provider traces diverged on an ungated dist file the
                // package actually ships: map the manifest entry directly
                // and let bundle-time discovery converge the transitive
                // closure. The lock records the mapping; no diagnostic —
                // the fallback resolves correctly, it just skips the trace.
                const fellBack = await mapManifestFallback(
                  spec,
                  provider,
                  extraConditions.includes("development"),
                );
                if (fellBack !== null && !("failed" in fellBack)) {
                  if (fallbackImports[fellBack.name] === undefined) {
                    fallbackImports[fellBack.name] = fellBack.url;
                  }
                  fallbackManifestDeps.set(
                    fellBack.name,
                    fellBack.deps.map((dep) => parseSpec(dep).name),
                  );
                  for (const dep of fellBack.deps) {
                    if (!seen.has(dep)) {
                      seen.add(dep);
                      fallbackNeeded.add(dep);
                    }
                  }
                  continue;
                }
                if (fellBack !== null) {
                  fallbackNote += `; probe: ${fellBack.failed.slice(0, 160)}`;
                }
                /* the classified error below stands, with fallback notes */
              }
            }
            missing.push(spec);
            installErrors[spec] =
              (classified.code === "resolve-subpath"
                ? `resolve-subpath: ${classified.reason}`
                : classified.reason) + fallbackNote;
          }
        }
      }
      // Transitive closure through manifests: what the pinned packages
      // themselves declare (react-dom asks scheduler) is fetched from the
      // provider and discovered the same way. One level — deeper graphs
      // converge at bundle time. Unreadable manifests contribute nothing.
      const seedPins = pinsFromMap(completeMap(generator.getMap()));
      const manifests = new Map<string, string>();
      for (const [name, url] of Object.entries(
        generator.getMap().imports ?? {},
      )) {
        if (url === undefined || name.includes("/")) continue;
        const version = seedPins[parseSpec(name).name]?.version;
        if (version === undefined) continue;
        const base = manifestBase(url, name, version);
        if (base !== null) manifests.set(name, base);
      }
      const needed = new Set<string>();
      const manifestDeps = new Map<string, Array<string>>();
      await Promise.all(
        [...manifests].map(async ([pkg, base]) => {
          let manifest: unknown;
          try {
            const text = await fetchTextWithTimeout(`${base}/package.json`);
            manifest = JSON.parse(text);
          } catch {
            return;
          }
          const specs = manifestDependencySpecs(manifest);
          const deps: Array<string> = [];
          for (const spec of specs) {
            const dep = parseSpec(spec).name;
            deps.push(dep);
            if (
              !seen.has(spec) &&
              !seen.has(dep) &&
              seedPins[dep] === undefined &&
              !(skipConfigPlugins && CONFIG_ONLY_VITE_PLUGINS[dep] === true)
            ) {
              seen.add(spec);
              needed.add(spec);
            }
          }
          deps.sort();
          if (deps.length > 0) manifestDeps.set(pkg, deps);
        }),
      );
      const neededList = [...new Set([...needed, ...fallbackNeeded])].sort();
      if (neededList.length > 0) {
        try {
          await generator.install(neededList.map((target) => ({ target })));
        } catch {
          for (const spec of neededList) {
            try {
              await generator.install({ target: spec });
            } catch {
              // Speculative transitive installs are best-effort; if a live codepath
              // actually imports the missing dependency, `bundleWorkspace` reports
              // it as an unresolved import.
            }
          }
        }
      }
      const raw = generator.getMap();
      // esm.sh ignores the `development` env condition (JSPM emits identical
      // URLs with and without it), so development workspaces map esm.sh
      // targets to `?dev` builds explicitly — React/Vue/Svelte runtimes
      // only expose their HMR integration (DevTools hook, `__VUE_HMR_RUNTIME__`)
      // in development builds. jspm.io targets are untouched: the generator
      // resolves conditions natively there. `pinsFromMap` parses the
      // pathname only, so the query string never disturbs pins.
      const devEsm =
        provider === "esm.sh" && extraConditions.includes("development");
      const devUrl = (value: string): string => {
        if (!devEsm || !value.startsWith("https://esm.sh/")) return value;
        if (value.includes("?dev") || value.includes("&dev")) return value;
        // Trailing-slash values are prefix mappings (`pkg/data/`), not
        // entry files: a `?dev` query lands mid-path and every join off
        // the prefix corrupts (`.../data/?devfile.json`). Data dirs have
        // no dev build anyway.
        if (value.endsWith("/")) return value;
        return value.includes("?") ? `${value}&dev` : `${value}?dev`;
      };
      const devImports: Record<string, string> = {};
      for (const [key, value] of Object.entries(raw.imports ?? {})) {
        devImports[key] = devUrl(value);
      }
      // Cross-provider fallback keys join beside the primary map (primary
      // wins on collision — the retry only ran for specs the primary
      // failed, so collisions are transitive overlaps, not conflicts).
      // Fallback keys take the same `?dev` mapping: a prod fallback entry
      // beside dev siblings loads two React copies (invalid hook call).
      for (const [key, value] of Object.entries(fallbackImports)) {
        if (devImports[key] === undefined) devImports[key] = devUrl(value);
      }
      const mergedScopes: Record<string, Record<string, string>> = {};
      for (const [scope, entries] of Object.entries(raw.scopes ?? {})) {
        mergedScopes[scope] = Object.fromEntries(
          Object.entries(entries).map(([key, value]) => [key, devUrl(value)]),
        );
      }
      for (const [scope, entries] of Object.entries(fallbackScopes)) {
        const target = mergedScopes[scope] ?? {};
        mergedScopes[scope] = target;
        for (const [key, value] of Object.entries(entries)) {
          if (target[key] === undefined) target[key] = value;
        }
      }
      const map: ImportMap = {
        imports: devImports,
        ...(Object.keys(mergedScopes).length === 0
          ? {}
          : { scopes: mergedScopes }),
      };
      const rawPins = pinsFromMap(map);
      // JSPM/esm.sh import-map URLs carry no `?deps=` query string, so
      // `pinsFromMap` yields empty `deps` for every live-resolved package.
      // Merge the fetched manifest edges back in so `remove()` keeps a
      // transitive pin its sibling still reaches.
      const pins: Record<
        string,
        { version: string; deps: Record<string, string> }
      > = { ...skippedPluginPins };
      for (const [name, pin] of Object.entries(rawPins)) {
        const merged: Record<string, string> = { ...pin.deps };
        for (const dep of manifestDeps.get(name) ??
          fallbackManifestDeps.get(name) ??
          []) {
          const depVersion = rawPins[dep]?.version;
          if (depVersion !== undefined && merged[dep] === undefined) {
            merged[dep] = depVersion;
          }
        }
        pins[name] = { version: pin.version, deps: merged };
      }
      for (const spec of specs) {
        const name = parseSpec(spec).name;
        if (
          pins[name] === undefined &&
          map.imports[name] === undefined &&
          !missing.includes(spec)
        ) {
          missing.push(spec);
        }
      }
      const discovery: Discovery = {
        pins,
        map,
        missing: missing.sort(),
        errors: { ...installErrors },
      };
      if (
        canCacheDiscovery &&
        discovery.missing.length === 0 &&
        Object.keys(discovery.errors).length === 0
      ) {
        discoveryMemoryCache.set(discoveryKey, discovery);
        if (typeof caches !== "undefined") {
          void caches
            .open(DISCOVERY_CACHE_NAME)
            .then((cache) =>
              cache.put(
                discoveryKey,
                new Response(JSON.stringify(discovery), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            )
            .catch(() => {});
        }
      }
      return {
        ok: true,
        value: discovery,
      };
    },
  };
}
