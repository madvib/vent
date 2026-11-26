// packages/vent/src/sw/sw.ts — the Service Worker: the origin's server.
//
// The page realm builds the workspace's bundles and publishes them to OPFS;
// this realm answers the origin's requests from what OPFS holds. It owns the
// bytes it serves and the announcement when they change — never the bundler,
// never the registry (see .oxlintrc.json: the SW wall).
//
// Install precaches the runtime assets (vent.js, sw.js, the Rolldown WASI
// worker satellite and wasm) so the first controlled navigation already runs
// offline. Activation claims immediately. Built bundles live in OPFS under
// `vent/dist/<name>.js`; runtime assets live in CacheStorage.
//
// Handlers live in the `sw_*` siblings; this module only wires the SW
// lifecycle events to them.

import {
  asRequest,
  fieldOf,
  RUNTIME_ASSETS,
  RUNTIME_CACHE,
  swClaimClients,
  swMatchWindows,
  swSkipWaiting,
} from "./sw_lifecycle.ts";
import { clientWorkspaces } from "./sw_workspace.ts";
import { CACHEABLE_REGISTRY_HOSTS } from "./sw_registry.ts";
import { subscribers } from "./sw_ops.ts";
import { answer, trackMountPaths } from "./sw_router.ts";

globalThis.addEventListener("install", (event: Event) => {
  const work = (async (): Promise<void> => {
    const cache = await caches.open(RUNTIME_CACHE);
    await cache.addAll([...RUNTIME_ASSETS]);
    await swSkipWaiting();
  })();
  const waitUntil: unknown = fieldOf(event, "waitUntil");
  if (typeof waitUntil === "function") waitUntil.call(event, work);
});

globalThis.addEventListener("activate", (event: Event) => {
  const waitUntil: unknown = fieldOf(event, "waitUntil");
  if (typeof waitUntil === "function") waitUntil.call(event, swClaimClients());
});

globalThis.addEventListener("fetch", (event: Event) => {
  const request = asRequest(fieldOf(event, "request"));
  if (request === null) return;
  const url = new URL(request.url);
  if (
    url.origin !== location.origin &&
    !(
      request.method === "GET" &&
      url.protocol === "https:" &&
      CACHEABLE_REGISTRY_HOSTS[url.hostname] === true
    )
  ) {
    return;
  }
  const clientId: unknown = fieldOf(event, "clientId");
  const resultingClientId: unknown = fieldOf(event, "resultingClientId");
  const respondWith: unknown = fieldOf(event, "respondWith");
  if (typeof respondWith !== "function") return;
  respondWith.call(
    event,
    answer(
      request,
      typeof clientId === "string" ? clientId : "",
      typeof resultingClientId === "string" ? resultingClientId : "",
    ),
  );
});

globalThis.addEventListener("message", (event: Event) => {
  const data: unknown = fieldOf(event, "data");
  if (data === null || typeof data !== "object") return;
  const kind: unknown = fieldOf(data, "kind");
  if (kind === "vent-subscribe") {
    const ports: unknown = fieldOf(event, "ports");
    const port: unknown = Array.isArray(ports) ? ports[0] : undefined;
    if (port instanceof MessagePort) subscribers.add(port);
    return;
  }
  if (kind === "vent-ops-mounts") {
    const wsId: unknown = fieldOf(data, "workspaceId");
    const paths: unknown = fieldOf(data, "paths");
    if (
      typeof wsId === "string" &&
      Array.isArray(paths) &&
      paths.every((entry): entry is string => typeof entry === "string")
    ) {
      trackMountPaths(wsId, [...paths]);
    }
    return;
  }
  if (kind === "vent-register-client") {
    const wsId: unknown = fieldOf(data, "workspaceId");
    const source: unknown = fieldOf(event, "source");
    if (
      typeof wsId === "string" &&
      source !== null &&
      typeof source === "object" &&
      "id" in source &&
      typeof source.id === "string"
    ) {
      clientWorkspaces.set(source.id, wsId);
    }
    return;
  }
  if (kind === "vent-bundle-updated") {
    const stamp: unknown = fieldOf(data, "stamp");
    const bundles: unknown = fieldOf(data, "bundles");
    const workspaceId: unknown = fieldOf(data, "workspaceId");
    const changedPath: unknown = fieldOf(data, "changedPath");
    const boundaries: unknown = fieldOf(data, "boundaries");
    const hmrSuppressed: unknown = fieldOf(data, "hmrSuppressed");
    const hmrCustomEvents: unknown = fieldOf(data, "hmrCustomEvents");
    const update = {
      kind: "vent-hmr-update",
      stamp,
      bundles,
      ...(typeof workspaceId === "string" ? { workspaceId } : {}),
      ...(typeof changedPath === "string" ? { changedPath } : {}),
      ...(typeof boundaries === "object" && boundaries !== null
        ? { boundaries }
        : {}),
      ...(hmrSuppressed === true ? { hmrSuppressed: true } : {}),
      ...(Array.isArray(hmrCustomEvents) && hmrCustomEvents.length > 0
        ? { hmrCustomEvents }
        : {}),
    };
    for (const port of subscribers) {
      try {
        port.postMessage(update);
      } catch {
        subscribers.delete(port);
      }
    }
    void swMatchWindows().then((windows) => {
      for (const peer of windows) {
        try {
          peer.post.call(peer.target, update);
        } catch {
          /* a gone client refuses the post; it will resync on reload */
        }
      }
    });
  }
});
