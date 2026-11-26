// packages/vent/src/page/client.ts — the document realm runtime.
//
// Boot: register `/vent/sw.js` → open the OPFS store → ingest workspace entries
// from `WorkspaceSource` when empty → `syncWorkspace` (writing `vent.lock.json`
// to OPFS so reloads verify `lockCovers` with zero network) → evaluate
// `vent.config.ts` (then `vite.config.ts` unless disabled) → `bundleWorkspace`
// → write `vent/dist/*.js` → notify the Service Worker. The editor and agent
// surface consume the workspace through `ventClient()`'s 14 typed methods.
//
// (Decomposed: public types in client_types.ts, shared helpers in
// client_shared.ts, session state in client_state.ts, the rebuild pipeline in
// client_rebuild.ts, RPC handlers in client_workspace/diagnostics/resolve/tasks/git,
// boot in client_boot.ts.)

import { isBundlerLoaded } from "../bundle/bundle.ts";
import { createClientState } from "./client_state.ts";
import { createRebuild } from "./client_rebuild.ts";
import { createBoot } from "./client_boot.ts";
import { createWorkspaceRpc } from "./client_workspace.ts";
import { createDiagnosticsRpc } from "./client_diagnostics.ts";
import { createResolveRpc } from "./client_resolve.ts";
import { createProbeRpc } from "./client_probe.ts";
import { createTasksRpc } from "./client_tasks.ts";
import type { VentClientOptions, VentPageClient } from "./client_types.ts";

export type {
  RebuildTimings,
  VentClientOptions,
  VentPageClient,
} from "./client_types.ts";
export { probeMapWithCustomEntries } from "./client_shared.ts";

/**
 * Creates the page client and starts the boot sequence. The client is usable
 * immediately for reads; `ready` settles once the first bundle lands in OPFS.
 */
export function ventClient(options: VentClientOptions = {}): VentPageClient {
  const state = createClientState(options);
  const { rebuild } = createRebuild(state);
  const { ready } = createBoot(state, rebuild);
  const client: VentPageClient = {
    ready,
    rebuild,
    workspaceId: state.workspaceId,
    getBundlerMode: () => state.bundlerMode,
    setBundlerMode: async (nextMode) => {
      await ready;
      if (nextMode === state.bundlerMode) return;
      state.bundlerMode = nextMode;
      await rebuild();
    },
    getEngine: () => state.engineMode,
    setEngine: async (nextEngine) => {
      await ready;
      if (nextEngine === state.engineMode) return;
      state.engineMode = nextEngine;
      await rebuild();
    },
    resolvedEngine: () =>
      state.lastResolvedEngine ??
      (state.engineMode === "lite" ||
      (state.engineMode === "auto" &&
        typeof globalThis.crossOriginIsolated === "boolean" &&
        !globalThis.crossOriginIsolated)
        ? "lite"
        : "rolldown"),
    isBundlerLoaded: () => isBundlerLoaded(),
    timings: () => state.lastTimings,
    ...createWorkspaceRpc(state, rebuild, ready),
    ...createDiagnosticsRpc(state, ready),
    ...createResolveRpc(state, rebuild),
    ...createProbeRpc(state),
    ...createTasksRpc(state),
  };
  state.client = client;
  return client;
}
