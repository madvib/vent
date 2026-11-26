// packages/vent/src/page/registry_cache.ts — cached registry fetching for the page registry adapter.
//
// Extracted from resolve.ts without behavior change.

/**
 * A stalled CDN must fail loudly as a resolve/bundle diagnostic, never hang
 * the boot forever. Thirty seconds is generous for pinned module bytes; the
 * route cache serves warm bytes instantly, so only a sick upstream waits
 * this long. Shared by the page client (bundle/config loads), the manifest
 * loop below, and the JSPM generator (installed via `setFetch`).
 */
export const REGISTRY_FETCH_TIMEOUT_MS = 30_000;

const REGISTRY_CACHE_NAME = "vent-registry-v1";
const CACHEABLE_REGISTRY_HOSTS: Readonly<Record<string, true>> = {
  "esm.sh": true,
  "ga.jspm.io": true,
  "npmlookup.jspm.io": true,
  "cdn.jsdelivr.net": true,
};

interface CachedFetchSnapshot {
  readonly status: number;
  readonly statusText: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body: ArrayBuffer;
}

const memoryRegistryCache = new Map<string, CachedFetchSnapshot>();
const inFlightRegistryFetches = new Map<string, Promise<CachedFetchSnapshot>>();

function isCacheableRegistryUrl(url: string, method = "GET"): boolean {
  if (method.toUpperCase() !== "GET") return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      CACHEABLE_REGISTRY_HOSTS[parsed.hostname] === true
    );
  } catch {
    return false;
  }
}

function responseFromSnapshot(snap: CachedFetchSnapshot): Response {
  return new Response(snap.body.slice(0), {
    status: snap.status,
    statusText: snap.statusText,
    headers: snap.headers.map((pair): [string, string] => [pair[0], pair[1]]),
  });
}

export async function cachedRegistryFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const method = init?.method ?? "GET";
  if (!isCacheableRegistryUrl(url, method)) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      REGISTRY_FETCH_TIMEOUT_MS,
    );
    const signals =
      init?.signal === undefined || init.signal === null
        ? [controller.signal]
        : [controller.signal, init.signal];
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.any(signals),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const memHit = memoryRegistryCache.get(url);
  if (memHit !== undefined) {
    return responseFromSnapshot(memHit);
  }

  const existing = inFlightRegistryFetches.get(url);
  if (existing !== undefined) {
    return responseFromSnapshot(await existing);
  }

  const work = (async (): Promise<CachedFetchSnapshot> => {
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(REGISTRY_CACHE_NAME);
        const hit = await cache.match(url);
        if (hit !== undefined) {
          const statusHeader = hit.headers.get("x-vent-cached-status");
          const status =
            statusHeader !== null ? Number(statusHeader) : hit.status;
          const headers: Array<[string, string]> = [];
          hit.headers.forEach((v, k) => {
            if (k !== "x-vent-cached-status") headers.push([k, v]);
          });
          const body = await hit.arrayBuffer();
          const snap: CachedFetchSnapshot = {
            status,
            statusText: hit.statusText,
            headers,
            body,
          };
          if (memoryRegistryCache.size < 1024) {
            memoryRegistryCache.set(url, snap);
          }
          return snap;
        }
      } catch {
        /* CacheStorage unavailable in non-browser or restricted context */
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      REGISTRY_FETCH_TIMEOUT_MS,
    );
    const signals =
      init?.signal === undefined || init.signal === null
        ? [controller.signal]
        : [controller.signal, init.signal];
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.any(signals),
      });
      const headers: Array<[string, string]> = [];
      response.headers.forEach((v, k) => {
        headers.push([k, v]);
      });
      const body = await response.arrayBuffer();
      const snap: CachedFetchSnapshot = {
        status: response.status,
        statusText: response.statusText,
        headers,
        body,
      };
      if (
        response.status === 200 ||
        (response.status >= 400 && response.status < 500)
      ) {
        if (memoryRegistryCache.size < 1024) {
          memoryRegistryCache.set(url, snap);
        }
        if (typeof caches !== "undefined") {
          void caches
            .open(REGISTRY_CACHE_NAME)
            .then((cache) =>
              cache.put(
                url,
                new Response(body.slice(0), {
                  status: 200,
                  headers: [
                    ...headers,
                    ["x-vent-cached-status", String(response.status)],
                  ],
                }),
              ),
            )
            .catch(() => {});
        }
      }
      return snap;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`registry fetch timed out after 30000ms: ${url}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  })();

  inFlightRegistryFetches.set(url, work);
  try {
    const snap = await work;
    return responseFromSnapshot(snap);
  } finally {
    inFlightRegistryFetches.delete(url);
  }
}

export async function fetchTextWithTimeout(url: string): Promise<string> {
  const response = await cachedRegistryFetch(url);
  if (!response.ok) throw new Error(`registry fetch failed: ${url}`);
  return response.text();
}
