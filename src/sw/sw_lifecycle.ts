// packages/vent/src/sw/sw_lifecycle.ts — SW lifecycle and client utilities.
//
// Extracted verbatim from sw.ts: runtime-asset precache constants, the
// untyped-global accessors, and the response helpers the other SW modules
// build on.

const RUNTIME_CACHE = "vent-runtime-v1";
const RUNTIME_ASSETS: ReadonlyArray<string> = [
  "/vent/vent.js",
  "/vent/sw.js",
  "/vent/wasi-worker-browser.mjs",
  "/vent/rolldown-binding.wasm32-wasi.wasm",
  "/vent/opfs.js",
];

function fieldOf(
  value: unknown,
  key: string | symbol,
  receiver?: unknown,
): unknown {
  if (typeof value !== "object" && typeof value !== "function")
    return undefined;
  if (value === null) return undefined;
  let current: unknown = value;
  while (
    typeof current === "function" ||
    (typeof current === "object" && current !== null)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (typeof descriptor.get === "function") {
        return descriptor.get.call(receiver ?? value);
      }
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

function asRequest(value: unknown): Request | null {
  return value instanceof Request ? value : null;
}

async function swSkipWaiting(): Promise<void> {
  const skipWaiting: unknown = fieldOf(globalThis, "skipWaiting");
  if (typeof skipWaiting !== "function") return;
  await skipWaiting.call(globalThis);
}

async function swClaimClients(): Promise<void> {
  const clients: unknown = fieldOf(globalThis, "clients");
  if (typeof clients !== "object" || clients === null) return;
  const claim: unknown = fieldOf(clients, "claim");
  if (typeof claim !== "function") return;
  await claim.call(clients);
}

async function swGetClientUrl(clientId: string): Promise<string | null> {
  const clients: unknown = fieldOf(globalThis, "clients");
  if (typeof clients !== "object" || clients === null) return null;
  const get: unknown = fieldOf(clients, "get");
  if (typeof get !== "function") return null;
  const client: unknown = await get.call(clients, clientId);
  if (typeof client !== "object" || client === null) return null;
  const url: unknown = fieldOf(client, "url");
  return typeof url === "string" ? url : null;
}

interface SwWindow {
  readonly id: unknown;
  readonly target: unknown;
  readonly post: (...args: Array<unknown>) => unknown;
}

async function swMatchWindows(): Promise<ReadonlyArray<SwWindow>> {
  const clients: unknown = fieldOf(globalThis, "clients");
  if (typeof clients !== "object" || clients === null) return [];
  const matchAll: unknown = fieldOf(clients, "matchAll");
  if (typeof matchAll !== "function") return [];
  const list: unknown = await matchAll.call(clients, { type: "window" });
  if (!Array.isArray(list)) return [];
  const out: Array<SwWindow> = [];
  for (const candidate of list) {
    const postMessage: unknown = fieldOf(candidate, "postMessage");
    if (typeof postMessage !== "function") continue;
    const postTarget: unknown = candidate;
    const postFn = postMessage;
    out.push({
      id: fieldOf(candidate, "id"),
      target: postTarget,
      post: (...args: Array<unknown>): unknown =>
        postFn.apply(postTarget, args),
    });
  }
  return out;
}
function withIsolation(headers: Headers): Headers {
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-embedder-policy", "require-corp");
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

function errorResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: withIsolation(
      new Headers({ "content-type": "text/plain; charset=utf-8" }),
    ),
  });
}

export {
  asRequest,
  errorResponse,
  fieldOf,
  RUNTIME_ASSETS,
  RUNTIME_CACHE,
  swClaimClients,
  swGetClientUrl,
  swMatchWindows,
  swSkipWaiting,
  withIsolation,
};
export type { SwWindow };
