// packages/vent/src/page/client_resolve.ts — dependency resolve RPC handlers.
//
// Extracted from client.ts without behavior change.

import type {
  Diagnostic,
  PackageProbeResult,
} from "../bundle/compatibility.ts";
import { classifySpecifier } from "../bundle/compatibility.ts";
import { probePackageCompatibility } from "../bundle/bundle.ts";
import {
  addToWorkspace,
  declaredRanges,
  parseSpec,
  readLock,
  remove,
  writeLock,
} from "../resolve/mod.ts";
import { createBrowserRegistry } from "./browser_registry.ts";
import { opfsWorkspaceFiles, resolveConditions } from "./resolve_workspace.ts";
import type { ClientState } from "./client_state.ts";
import type { VentPageClient } from "./client_types.ts";

export type ResolveRpc = Pick<VentPageClient, "resolveRemove" | "resolveAdd">;

import { isObjectRecord } from "./client_shared.ts";
import type { RebuildFn } from "./client_rebuild.ts";
export function createResolveRpc(
  state: ClientState,
  rebuild: RebuildFn,
): ResolveRpc {
  const diagnostics = state.diagnostics;
  const options = state.options;
  const registryFetch = state.registryFetch;
  return {
    resolveRemove: async (input) => {
      const active = state.requireStore();
      const manifestText = await active.readText("package.json");
      const lockText = await active.readText("vent.lock.json");
      if (!manifestText.ok || !lockText.ok) return { pruned: [] };
      let rawPkg: unknown;
      try {
        rawPkg = JSON.parse(manifestText.value);
      } catch {
        return { pruned: [] };
      }
      if (
        typeof rawPkg !== "object" ||
        rawPkg === null ||
        Array.isArray(rawPkg)
      ) {
        return { pruned: [] };
      }
      let parsedLock: unknown;
      try {
        parsedLock = JSON.parse(lockText.value);
      } catch {
        return { pruned: [] };
      }
      const locked = readLock(parsedLock);
      if (!locked.ok) return { pruned: [] };
      let declaration = { dependencies: declaredRanges(rawPkg) };
      let currentLock = locked.value;
      const prunedSet = new Set<string>();
      for (const spec of input.specs) {
        const name = parseSpec(spec).name;
        const removed = remove(name, declaration, currentLock);
        if (!removed.ok) continue;
        declaration = removed.value.manifest;
        currentLock = removed.value.lock;
        for (const pruned of removed.value.pruned) prunedSet.add(pruned);
      }
      const nextPkg: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(rawPkg)) {
        nextPkg[key] = value;
      }
      for (const field of ["dependencies", "devDependencies"]) {
        const table: unknown = isObjectRecord(rawPkg)
          ? rawPkg[field]
          : undefined;
        if (
          typeof table !== "object" ||
          table === null ||
          Array.isArray(table)
        ) {
          continue;
        }
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(table)) {
          if (!prunedSet.has(key)) kept[key] = value;
        }
        nextPkg[field] = kept;
      }
      await active.write("package.json", JSON.stringify(nextPkg, null, 2));
      await active.write("vent.lock.json", writeLock(currentLock));
      await rebuild();
      return { pruned: [...prunedSet].sort() };
    },
    resolveAdd: async (input) => {
      const parsed = parseSpec(input.spec.trim());
      const directVerdict = classifySpecifier(parsed.name, "package.json");
      if (directVerdict.kind === "refused") {
        diagnostics.push(directVerdict.diagnostic);
        const refusedProbe: PackageProbeResult = {
          spec: input.spec,
          name: parsed.name,
          version: parsed.range ?? null,
          status: "refused",
          seams: [],
          diagnostics: [directVerdict.diagnostic],
        };
        return {
          added: parsed.name,
          missing: [input.spec],
          compatibility: refusedProbe,
        };
      }
      const active = state.requireStore();
      const { provider, conditions, scopedRegistries } =
        await resolveConditions(active);
      const mergedScoped =
        scopedRegistries === undefined && options.scopedRegistries === undefined
          ? undefined
          : { ...scopedRegistries, ...options.scopedRegistries };
      const added = await addToWorkspace(
        opfsWorkspaceFiles(active),
        [createBrowserRegistry(provider, conditions, mergedScoped)],
        input.spec,
      );
      if (!added.ok) {
        const errDiag: Diagnostic = {
          path: "package.json",
          severity: "error",
          code: "resolve-error",
          message: added.error.message,
          remediation: `Pin a browser-resolvable version of ${parsed.name}, or replace it with a Web Platform API.`,
        };
        diagnostics.push(errDiag);
        return {
          added: parsed.name,
          missing: [input.spec],
          compatibility: {
            spec: input.spec,
            name: parsed.name,
            version: parsed.range ?? null,
            status: "refused",
            seams: [],
            diagnostics: [errDiag],
          },
        };
      }
      await rebuild();
      const map = await state.withCustomMap(
        active,
        added.value.lock.map ?? { imports: {} },
      );
      const pinVersion =
        added.value.lock.pins[parsed.name]?.version ?? parsed.range ?? null;
      const compatibility = await probePackageCompatibility({
        spec: input.spec,
        name: parsed.name,
        version: pinVersion,
        map,
        missing: added.value.missing,
        fetch: registryFetch,
      });
      for (const diag of compatibility.diagnostics) {
        if (
          !diagnostics.some(
            (existing) =>
              existing.code === diag.code && existing.message === diag.message,
          )
        ) {
          diagnostics.push(diag);
        }
      }
      return {
        added: parsed.name,
        missing: [...added.value.missing],
        compatibility,
      };
    },
  };
}
