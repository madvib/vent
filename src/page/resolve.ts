// packages/vent/src/page/resolve.ts — the browser registry adapter.
//
// Wraps `@jspm/generator` as `vent/resolve`'s `Registry` port and maps the
// workspace documents (`manifest`/`config`/`lock`) onto OPFS paths
// (`package.json`/`vent.json`/`vent.lock.json`). Solid workspaces add the
// `"solid"` export condition so `solid-js` and `@ark-ui/solid` resolve their
// browser DOM builds instead of SSR shapes.
//
// (Decomposed: fetch caches in registry_cache.ts, manifest fallbacks in
// registry_fallback.ts, scoped providers in scoped_providers.ts, the registry
// in browser_registry.ts, workspace documents in resolve_workspace.ts.)

import type { Providers } from "../resolve/mod.ts";

export {
  REGISTRY_FETCH_TIMEOUT_MS,
  fetchTextWithTimeout,
} from "./registry_cache.ts";
export { manifestBase, classifyProviderError } from "./registry_fallback.ts";
export type { ScopedRegistries } from "./scoped_providers.ts";
export { createBrowserRegistry } from "./browser_registry.ts";
export { opfsWorkspaceFiles, resolveConditions } from "./resolve_workspace.ts";
export type { Providers };
