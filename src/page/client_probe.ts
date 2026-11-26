// packages/vent/src/page/client_probe.ts — dependency probe RPC handlers.
//
// Extracted from client.ts without behavior change.

import { classifySpecifier } from "../bundle/compatibility.ts";
import { probePackageCompatibility } from "../bundle/bundle.ts";
import { VENT_RUNTIME_GUIDE } from "../bundle/support_matrix.ts";
import { parseSpec } from "../resolve/mod.ts";
import { createBrowserRegistry } from "./browser_registry.ts";
import { resolveConditions } from "./resolve_workspace.ts";
import type { ClientState } from "./client_state.ts";
import type { VentPageClient } from "./client_types.ts";

export type ProbeRpc = Pick<VentPageClient, "resolveProbe" | "capabilitiesGet">;

export function createProbeRpc(state: ClientState): ProbeRpc {
  const options = state.options;
  const registryFetch = state.registryFetch;
  return {
    resolveProbe: async (input) => {
      const parsed = parseSpec(input.spec.trim());
      const directVerdict = classifySpecifier(parsed.name, "package.json");
      if (directVerdict.kind === "refused") {
        return {
          spec: input.spec,
          name: parsed.name,
          version: parsed.range ?? null,
          status: "refused",
          seams: [],
          diagnostics: [directVerdict.diagnostic],
        };
      }
      if (directVerdict.kind === "polyfill") {
        const vfsShim =
          directVerdict.url === "vent://vfs/node:fs" ||
          directVerdict.url === "vent://vfs/node:fs/promises";
        return {
          spec: input.spec,
          name: parsed.name,
          version: parsed.range ?? null,
          status: "seam",
          seams: [
            {
              kind: vfsShim ? "vfs-sandbox" : "node-polyfill",
              specifier: parsed.name,
              detail: vfsShim
                ? "Uses workspace-sandboxed OPFS virtual filesystem (confined to /; paths outside workspace throw EACCES)."
                : `Maps ${parsed.name} to browser polyfill ${directVerdict.url}; verify runtime behavior with a workspace test.`,
            },
          ],
          diagnostics: [],
        };
      }
      const active = state.requireStore();
      const { provider, conditions, scopedRegistries } =
        await resolveConditions(active);
      const mergedScoped =
        scopedRegistries === undefined && options.scopedRegistries === undefined
          ? undefined
          : { ...scopedRegistries, ...options.scopedRegistries };
      const discovered = await createBrowserRegistry(
        provider,
        conditions,
        mergedScoped,
      ).discover([input.spec]);
      if (!discovered.ok) {
        return {
          spec: input.spec,
          name: parsed.name,
          version: parsed.range ?? null,
          status: "refused",
          seams: [],
          diagnostics: [
            {
              path: "package.json",
              severity: "error",
              code: "resolve-error",
              message: discovered.error.message,
              remediation: `Pin a browser-resolvable version of ${parsed.name}, or replace it with a Web Platform API.`,
            },
          ],
        };
      }
      return await probePackageCompatibility({
        spec: input.spec,
        name: parsed.name,
        version:
          discovered.value.pins[parsed.name]?.version ?? parsed.range ?? null,
        map: await state.withCustomMap(active, discovered.value.map),
        missing: discovered.value.missing,
        fetch: registryFetch,
      });
    },
    capabilitiesGet: async () => VENT_RUNTIME_GUIDE,
  };
}
