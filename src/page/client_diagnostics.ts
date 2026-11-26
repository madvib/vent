// packages/vent/src/page/client_diagnostics.ts — diagnostics RPC handlers.
//
// Extracted from client.ts without behavior change.

import { isWorkspaceSourcePath } from "../opfs/opfs.ts";
import { DIAGNOSTICS_OPFS_PATH } from "../sw/paths.ts";
import type { ClientState } from "./client_state.ts";
import type { VentPageClient } from "./client_types.ts";

export type DiagnosticsRpc = Pick<
  VentPageClient,
  | "diagQuery"
  | "diagIngress"
  | "registerAnalyzer"
  | "diagnoseBuffer"
  | "onDiagnosticsChange"
>;

export function createDiagnosticsRpc(
  state: ClientState,
  ready: Promise<void>,
): DiagnosticsRpc {
  const diagnostics = state.diagnostics;
  return {
    diagQuery: async () => ({ diagnostics: [...diagnostics] }),
    diagIngress: async (input) => {
      // Stale rebuilds report into the void (see rebuildGeneration).
      if (
        input.generation !== undefined &&
        input.generation !== state.rebuildGeneration
      ) {
        return { received: 0 };
      }
      state.applyDiagReplace(input.replace);
      for (const diagnostic of input.diagnostics) {
        diagnostics.push(diagnostic);
      }
      if (state.store !== null) {
        await state.store.write(
          DIAGNOSTICS_OPFS_PATH,
          JSON.stringify(diagnostics),
        );
      }
      state.notifyDiagnostics();
      return { received: input.diagnostics.length };
    },
    registerAnalyzer: (analyzer) => {
      state.registeredAnalyzers.set(analyzer.name, analyzer);
      return () => {
        if (state.registeredAnalyzers.get(analyzer.name) === analyzer) {
          state.registeredAnalyzers.delete(analyzer.name);
        }
      };
    },
    diagnoseBuffer: async (input) => {
      await ready;
      const active = state.requireStore();
      const paths = (await active.list()).filter((p) => isWorkspaceSourcePath(p));
      const files: Record<string, string> = {};
      for (const p of paths) {
        const r = await active.readText(p);
        if (r.ok) files[p] = r.value;
      }
      const found = await state.runWorkspaceAnalyzers(active, files, input);
      await active.write(DIAGNOSTICS_OPFS_PATH, JSON.stringify(diagnostics));
      state.notifyDiagnostics();
      return found;
    },
    onDiagnosticsChange: (listener) => {
      state.diagListeners.add(listener);
      return () => {
        state.diagListeners.delete(listener);
      };
    },
  };
}
