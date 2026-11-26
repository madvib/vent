// packages/vent/src/page/client_boot.ts — boot sequence and service-worker ops channel.
//
// Extracted from client.ts without behavior change.

import {
  createOpfsStore,
  fromSnapshotUrl,
  ingestWorkspaceSource,
  projectRoot,
  type OpfsStore,
} from "../opfs/opfs.ts";
import { createMemoryStore } from "../opfs/memory.ts";
import { declaredRanges, lockCovers, readLock } from "../resolve/mod.ts";
import { DIAGNOSTICS_OPFS_PATH } from "../sw/paths.ts";
import { isDiagnostic, isObjectRecord } from "./client_shared.ts";
import type { ClientState } from "./client_state.ts";
import type { RebuildFn } from "./client_rebuild.ts";

export function createBoot(
  state: ClientState,
  rebuild: RebuildFn,
): { readonly ready: Promise<void> } {
  const diagnostics = state.diagnostics;
  const options = state.options;
  const workspaceId = state.workspaceId;
  const ready = (async (): Promise<void> => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      try {
        // Scope root: the worker serves the whole origin (app + preview),
        // not just `/vent/*`. The asset response carries
        // `Service-Worker-Allowed: /` to permit the wider scope.
        await navigator.serviceWorker.register("/vent/sw.js", { scope: "/" });
        const announce = (): void => {
          try {
            navigator.serviceWorker.controller?.postMessage({
              kind: "vent-register-client",
              workspaceId,
            });
          } catch {
            /* controller may be absent pre-claim; fetch routing falls back to ?id= */
          }
        };
        announce();
        navigator.serviceWorker.addEventListener("controllerchange", announce);
      } catch {
        /* offline-first boot continues without SW control */
      }
    }
    const inMemory = options.storage === "memory";
    const active: OpfsStore = inMemory
      ? createMemoryStore()
      : createOpfsStore(
          await projectRoot(workspaceId !== "" ? workspaceId : undefined),
        );
    state.store = active;
    const listed = await active.list();
    const source =
      options.source ??
      globalThis.__ventSource ??
      (typeof globalThis.__ventSnapshotUrl === "string"
        ? fromSnapshotUrl(globalThis.__ventSnapshotUrl)
        : undefined);
    let coldIngested = false;
    if (listed.length === 0 && source !== undefined) {
      try {
        const ingested = await ingestWorkspaceSource(active, source);
        coldIngested = ingested.ok && ingested.value.length > 0;
      } catch {
        /* an unreachable source leaves an empty workspace; edits still work */
      }
    }
    // A reloaded or second-tab document shares OPFS with the document that
    // already built: when the seeded store already holds built bundles under
    // `vent/dist/` and a covering lock, skip the redundant build so this page
    // does not tear an in-flight bundle read.
    if (
      listed.some(
        (path) => path.startsWith("vent/dist/") && path.endsWith(".js"),
      )
    ) {
      const manifestText = await active.readText("package.json");
      const lockText = await active.readText("vent.lock.json");
      try {
        const manifest: unknown = manifestText.ok
          ? JSON.parse(manifestText.value)
          : {};
        const locked: unknown = lockText.ok
          ? JSON.parse(lockText.value)
          : undefined;
        const declaration = { dependencies: declaredRanges(manifest) };
        const lock = readLock(locked);
        if (lock.ok && lockCovers(lock.value, declaration)) {
          const savedDiag = await active.readText(DIAGNOSTICS_OPFS_PATH);
          if (savedDiag.ok) {
            const parsedDiag: unknown = JSON.parse(savedDiag.value);
            if (Array.isArray(parsedDiag)) {
              diagnostics.length = 0;
              for (const item of parsedDiag) {
                if (isDiagnostic(item)) diagnostics.push(item);
              }
            }
          }
          return;
        }
      } catch {
        /* fall through to the rebuild below */
      }
    }
    if (listed.length > 0 || coldIngested) {
      // The boot's own initial bundle: the booting page loads it itself, so no
      // broadcast. Edit-triggered rebuilds (workspaceWrite/modeSet) notify.
      await rebuild(false);
    }
  })();
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data: unknown = event.data;
      if (!isObjectRecord(data) || data["kind"] !== "vent-ops-request") return;
      const port = event.ports[0];
      if (port === undefined) return;
      const id: unknown = data["id"];
      const url: unknown = data["url"];
      const method: unknown = data["method"];
      const headers: unknown = data["headers"];
      const body: unknown = data["body"];
      void (async (): Promise<void> => {
        const answer = async (): Promise<{
          readonly status: number;
          readonly headers: Record<string, string>;
          readonly body: string | ArrayBuffer | null;
        }> => {
          if (state.opsApp === null || typeof url !== "string") {
            return { status: 503, headers: {}, body: null };
          }
          const headerPairs =
            Array.isArray(headers) &&
            headers.every(
              (entry): entry is [string, string] =>
                Array.isArray(entry) &&
                entry.length === 2 &&
                entry.every((item): item is string => typeof item === "string"),
            )
              ? headers
              : undefined;
          const request =
            headerPairs === undefined && !(body instanceof ArrayBuffer)
              ? new Request(url, {
                  method: typeof method === "string" ? method : "GET",
                })
              : new Request(url, {
                  method: typeof method === "string" ? method : "GET",
                  ...(headerPairs === undefined
                    ? {}
                    : { headers: headerPairs }),
                  ...(body instanceof ArrayBuffer ? { body } : {}),
                });
          const response = await state.opsApp.fetch(request);
          const outHeaders: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            outHeaders[key] = value;
          });
          const contentType = response.headers.get("content-type") ?? "";
          if (
            contentType.includes("application/json") ||
            contentType.startsWith("text/")
          ) {
            return {
              status: response.status,
              headers: outHeaders,
              body: await response.text(),
            };
          }
          return {
            status: response.status,
            headers: outHeaders,
            body: await response.arrayBuffer(),
          };
        };
        try {
          const out = await answer();
          port.postMessage({ kind: "vent-ops-response", id, ...out });
        } catch {
          port.postMessage({
            kind: "vent-ops-response",
            id,
            status: 500,
            headers: {},
            body: null,
          });
        }
      })();
    });
  }
  return { ready };
}
