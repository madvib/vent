// packages/vent/src/page/client_workspace.ts — workspace and environment RPC handlers.
//
// Extracted from client.ts without behavior change.

import { isWorkspaceSourcePath } from "../opfs/opfs.ts";
import { base64Decode, base64Encode, isTextPath } from "./client_shared.ts";
import type { ClientState } from "./client_state.ts";
import type { VentPageClient } from "./client_types.ts";

export type WorkspaceRpc = Pick<
  VentPageClient,
  | "workspaceRead"
  | "workspaceWrite"
  | "workspaceList"
  | "workspaceRemove"
  | "workspaceRename"
  | "modeGet"
  | "modeSet"
  | "environmentGet"
  | "envGet"
>;

import type { RebuildFn } from "./client_rebuild.ts";
export function createWorkspaceRpc(
  state: ClientState,
  rebuild: RebuildFn,
  ready: Promise<void>,
): WorkspaceRpc {
  const readSeedFile = async (
    path: string,
  ): Promise<
    | { readonly path: string; readonly text: string }
    | { readonly path: string; readonly b64: string }
  > => {
    const active = state.requireStore();
    if (isTextPath(path)) {
      const text = await active.readText(path);
      if (!text.ok) throw new Error(text.error.message);
      return { path, text: text.value };
    }
    const bytes = await active.read(path);
    if (!bytes.ok) throw new Error(bytes.error.message);
    return { path, b64: base64Encode(bytes.value) };
  };
  return {
    workspaceRead: async (input) => readSeedFile(input.path),
    workspaceWrite: async (input) => {
      const active = state.requireStore();
      const bytes =
        "text" in input
          ? new TextEncoder().encode(input.text)
          : base64Decode(input.b64);
      const path = input.path;
      const result = await active.write(path, bytes);
      if (!result.ok) throw new Error(result.error.message);
      // Test files are not app bundle input: skip the rebuild (and its HMR
      // reload) so `workspaceWrite` on a `.test.ts` never reloads the page.
      // Silent writes skip it too: multi-file seeds (template + overlays)
      // write N files and rebuild once, instead of rebuilding N times —
      // each intermediate rebuild re-resolves the world and can wedge a
      // 15s fetch timeout behind N queued runs.
      if (
        input.silent !== true &&
        !path.endsWith(".test.ts") &&
        !path.endsWith(".test.js") &&
        !path.endsWith(".spec.ts")
      ) {
        await rebuild({ changedPath: path });
      }
      return { path, bytes: bytes.length };
    },
    workspaceList: async () => {
      const active = state.requireStore();
      return {
        paths: (await active.list()).filter((p) => isWorkspaceSourcePath(p)),
      };
    },
    workspaceRemove: async (input) => {
      const active = state.requireStore();
      if (!isWorkspaceSourcePath(input.path)) {
        throw new Error(`refused workspace path: ${input.path}`);
      }
      const result = await active.remove(input.path);
      if (!result.ok) throw new Error(result.error.message);
      if (input.silent !== true) await rebuild();
      return { path: input.path, removed: true };
    },
    workspaceRename: async (input) => {
      const active = state.requireStore();
      if (
        !isWorkspaceSourcePath(input.from) ||
        !isWorkspaceSourcePath(input.to)
      ) {
        throw new Error(`refused workspace path: ${input.from} -> ${input.to}`);
      }
      if (input.from === "vent.lock.json" || input.to === "vent.lock.json") {
        throw new Error("refused workspace path: vent.lock.json");
      }
      const existing = await active.read(input.from);
      if (!existing.ok) throw new Error(existing.error.message);
      const written = await active.write(input.to, existing.value);
      if (!written.ok) throw new Error(written.error.message);
      const removed = await active.remove(input.from);
      if (!removed.ok) throw new Error(removed.error.message);
      await rebuild();
      return { from: input.from, to: input.to, bytes: existing.value.length };
    },
    modeGet: async () => ({ mode: state.mode }),
    modeSet: async (input) => {
      state.mode = input.mode;
      await ready;
      await rebuild();
      return { mode: state.mode };
    },
    environmentGet: async () => {
      const env = state.bundleEnv();
      const exposed = new Set(env.expose ?? []);
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(env.values)) {
        if (exposed.has(key)) values[key] = value;
      }
      return { values };
    },
    envGet: async (input) => {
      const env = state.bundleEnv();
      const exposed = new Set(env.expose ?? []);
      if (!exposed.has(input.name)) return { value: null };
      return { value: env.values[input.name] ?? null };
    },
  };
}
