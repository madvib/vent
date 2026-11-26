// packages/vent/src/sw/sw_registry.ts — registry upstream answer.
//
// Extracted verbatim from sw.ts: the cache-first registry responder for
// cacheable package hosts.

import { errorResponse } from "./sw_lifecycle.ts";

const REGISTRY_CACHE = "vent-registry-v1";
const CACHEABLE_REGISTRY_HOSTS: Readonly<Record<string, true>> = {
  "esm.sh": true,
  "ga.jspm.io": true,
  "npmlookup.jspm.io": true,
  "cdn.jsdelivr.net": true,
};

async function answerRegistry(request: Request): Promise<Response> {
  const cache = await caches.open(REGISTRY_CACHE);
  const cached = await cache.match(request.url);
  if (cached !== undefined && !cached.headers.has("x-vent-cached-status")) {
    return cached;
  }
  if (
    cached !== undefined &&
    cached.headers.get("x-vent-cached-status") === "200"
  ) {
    const headers = new Headers(cached.headers);
    headers.delete("x-vent-cached-status");
    return new Response(cached.body, {
      status: 200,
      statusText: cached.statusText,
      headers,
    });
  }
  try {
    const upstream = await fetch(request);
    if (upstream.ok) {
      await cache.put(request.url, upstream.clone());
    }
    return upstream;
  } catch {
    if (cached !== undefined) return cached;
    return errorResponse(502, "upstream fetch failed");
  }
}

export { answerRegistry, CACHEABLE_REGISTRY_HOSTS, REGISTRY_CACHE };
