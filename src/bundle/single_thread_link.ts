// packages/vent/src/bundle/single_thread_link.ts — workspace module
// compilation worklist for the single-threaded bundler. Per-phase helpers
// live in `single_thread_link_*` siblings; this module keeps entry selection
// over the compiled graph.

import { isSfcPath } from "./probe.ts";
import type {
  LinkedModuleGraph,
  SingleThreadBundleContext,
} from "./single_thread_context.ts";
import { createLinkState, moduleUrlFor } from "./single_thread_link_state.ts";
import { compileModule } from "./single_thread_link_module.ts";

/**
 * Compiles every workspace module through the single-threaded pipeline and
 * returns each module's output keyed by path: the HMR artifact step serves
 * these per-module (reference-linked, already module-granular) regardless of
 * engine path, since the Rolldown worker emits only the entry bundle.
 * `bundleEntrySingleThreaded` is entry selection over this map.
 */
export async function compileWorkspaceModules(
  ctx: SingleThreadBundleContext,
): Promise<LinkedModuleGraph> {
  const state = createLinkState(ctx);

  // Every compilable workspace path: entries, relatives, styles. Config
  // files and manifests are not modules.
  const modulePaths = Object.keys(ctx.files)
    .filter(
      (path) =>
        path.endsWith(".js") ||
        path.endsWith(".mjs") ||
        path.endsWith(".ts") ||
        path.endsWith(".tsx") ||
        path.endsWith(".jsx") ||
        isSfcPath(path) ||
        path.endsWith(".css"),
    )
    .sort();
  // The compile worklist: every compilable path, plus every local target an
  // importer minted a URL for (assets and other non-compilable locals need
  // bytes behind their URLs too). Each module compiles exactly once; a
  // compile mints URLs synchronously, so newly reachable modules queue
  // before the next dequeue. Cycles terminate: minting never compiles.
  const out: Record<string, string> = {};
  const queued = new Set<string>(modulePaths);
  const queue = [...modulePaths];
  let head = 0;
  while (head < queue.length) {
    const modulePath = queue[head];
    head += 1;
    if (modulePath === undefined) continue;
    out[modulePath] = await compileModule(state, modulePath);
    for (const minted of state.moduleKeys.keys()) {
      if (!queued.has(minted)) {
        queued.add(minted);
        queue.push(minted);
      }
    }
  }
  // Every compiled module gets a served URL, whether or not an importer
  // named it: the bundler emits the full map, and unreferenced modules
  // are unreachable bytes, never missing ones.
  const urls: Record<string, string> = {};
  for (const modulePath of Object.keys(out)) {
    urls[modulePath] = moduleUrlFor(state, modulePath);
  }
  return { modules: out, urls };
}
