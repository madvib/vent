// packages/vent/src/sw/sw_ops.ts — ops forwarding plane.
//
// Extracted verbatim from sw.ts: ops request forwarding to the live page
// and the subscriber registry.

import { fieldOf, swMatchWindows } from "./sw_lifecycle.ts";
import { clientWorkspaces } from "./sw_workspace.ts";

/**
 * Query keys marking a navigation as host chrome, not workspace bytes.
 * Vent owns the mechanism (pass through to upstream); the host owns the
 * vocabulary. Without this, a claimed SW would serve the workspace app
 * for the host's own chrome URL after reload.
 */
const CHROME_QUERY_KEYS: ReadonlyArray<string> = ["mode"];

/**
 * Host-owned path namespaces Vent passes through to upstream on reload.
 * Vent owns the mechanism; the host owns the vocabulary. `/__vent/*` is
 * Vent's own ops plane and is excluded by the caller.
 */
const HOST_PASSTHROUGH_PREFIXES: ReadonlyArray<string> = [
  "/__",
  "/editor/",
  "/doltlite/",
];

/**
 * In-flight ops forwards: the SW posted a `vent-ops-request` to a live
 * page and waits for its `vent-ops-response` on the transferred port.
 */
const opsPending = new Map<
  string,
  {
    readonly resolve: (response: Response) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }
>();
let opsSequence = 0;

/**
 * Forwards an ops request to the workspace's live page, which answers it
 * through its in-process Hono app. The request's bytes cross realms over
 * a `MessageChannel`: the SW posts `vent-ops-request` with a transferred
 * port, the page answers `vent-ops-response` on that port, and the SW
 * serves the answer as its own response. No live page (or no answer
 * within the deadline) falls through to the GET-only dispatch below.
 */
async function opsFetch(
  request: Request,
  workspaceId: string,
): Promise<Response | null> {
  const windows = await swMatchWindows();
  const target = windows.find(
    (candidate) =>
      typeof candidate.id === "string" &&
      (workspaceId === "" ||
        clientWorkspaces.get(candidate.id) === workspaceId),
  );
  if (target === undefined) return null;
  const channel = new MessageChannel();
  const id = `ops-${(opsSequence += 1)}`;
  const body =
    request.method === "GET" || request.method === "HEAD"
      ? null
      : await request.clone().arrayBuffer();
  const answered = new Promise<Response | null>((resolve) => {
    const timer = setTimeout(() => {
      opsPending.delete(id);
      resolve(null);
    }, 10_000);
    opsPending.set(id, {
      resolve: (response) => {
        clearTimeout(timer);
        opsPending.delete(id);
        resolve(response);
      },
      reject: () => {
        clearTimeout(timer);
        opsPending.delete(id);
        resolve(null);
      },
      timer,
    });
  });
  channel.port1.onmessage = (event: MessageEvent): void => {
    const pending = opsPending.get(id);
    if (pending === undefined) return;
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    if (fieldOf(data, "kind") !== "vent-ops-response") return;
    if (fieldOf(data, "id") !== id) return;
    const status: unknown = fieldOf(data, "status");
    const headers: unknown = fieldOf(data, "headers");
    const payload: unknown = fieldOf(data, "body");
    const headerPairs: Record<string, string> = {};
    if (headers !== null && typeof headers === "object") {
      for (const [key, value] of Object.entries(headers)) {
        if (typeof value === "string") headerPairs[key] = value;
      }
    }
    pending.resolve(
      new Response(
        typeof payload === "string"
          ? payload
          : payload instanceof ArrayBuffer
            ? payload
            : null,
        {
          status: typeof status === "number" ? status : 500,
          headers: headerPairs,
        },
      ),
    );
  };
  try {
    target.post.call(
      target.target,
      {
        kind: "vent-ops-request",
        id,
        url: request.url,
        method: request.method,
        headers: [...request.headers.entries()],
        body,
      },
      [channel.port2],
    );
  } catch {
    const pending = opsPending.get(id);
    if (pending !== undefined) {
      clearTimeout(pending.timer);
      opsPending.delete(id);
    }
    return null;
  }
  return answered;
}

/** Ports documents took to hear bundle changes: a frame never hears a message posted to its window. */
const subscribers = new Set<MessagePort>();

export {
  CHROME_QUERY_KEYS,
  HOST_PASSTHROUGH_PREFIXES,
  opsFetch,
  opsPending,
  opsSequence,
  subscribers,
};
