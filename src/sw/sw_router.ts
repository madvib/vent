// packages/vent/src/sw/sw_router.ts — request router and mount registry.
//
// Extracted verbatim from sw.ts (via sw_ops.ts): the top-level request
// router plus the mount-path tracking and matching it depends on.

import { OPS_PREFIX } from "./paths.ts";
import { errorResponse } from "./sw_lifecycle.ts";
import { answerRegistry, CACHEABLE_REGISTRY_HOSTS } from "./sw_registry.ts";
import {
  CHROME_QUERY_KEYS,
  HOST_PASSTHROUGH_PREFIXES,
  opsFetch,
} from "./sw_ops.ts";
import { answerRuntime, answerWorkspace } from "./sw_workspace_answer.ts";
import { resolveRequestWorkspaceId } from "./sw_workspace.ts";

async function answer(
  request: Request,
  clientId: string,
  resultingClientId = "",
): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== location.origin) {
    if (
      request.method === "GET" &&
      url.protocol === "https:" &&
      CACHEABLE_REGISTRY_HOSTS[url.hostname] === true
    ) {
      return answerRegistry(request);
    }
    try {
      return await fetch(request);
    } catch {
      return errorResponse(502, "upstream fetch failed");
    }
  }
  // The ops plane answers first for its own paths: same-origin requests
  // to `/__vent/*` or a mount path some workspace's page announced (any
  // method — procedures POST) forward to the live page, which answers
  // through its in-process Hono app. The cheap pre-gate compares first
  // segments only; `isOpsPath` confirms the exact workspace's patterns.
  // Only a forward with no live page (or no answer) falls through; the
  // app's own miss envelope is a real answer and never falls through.
  if (
    url.pathname.startsWith(`${OPS_PREFIX}/`) ||
    opsFirstSegments.has(url.pathname.split("/")[1] ?? "")
  ) {
    const workspaceId = await resolveRequestWorkspaceId(
      request,
      clientId,
      resultingClientId,
    );
    if (isOpsPath(url.pathname, workspaceId)) {
      const forwarded = await opsFetch(request, workspaceId);
      if (forwarded !== null) return forwarded;
    }
  }
  if (
    !url.pathname.startsWith(OPS_PREFIX) &&
    HOST_PASSTHROUGH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
  ) {
    if (
      request.method === "GET" &&
      (url.pathname.startsWith("/editor/") ||
        url.pathname.startsWith("/doltlite/"))
    ) {
      return answerRuntime(request);
    }
    try {
      return await fetch(request);
    } catch {
      return errorResponse(502, "upstream fetch failed");
    }
  }
  if (request.method !== "GET") return errorResponse(405, "method not allowed");
  if (url.pathname.startsWith("/vent/")) return answerRuntime(request);
  if (
    request.mode === "navigate" &&
    CHROME_QUERY_KEYS.some((key) => url.searchParams.has(key))
  ) {
    return answerRuntime(request);
  }
  return answerWorkspace(request, clientId, resultingClientId);
}

/** Mount paths each workspace's page announced for ops forwarding. */
const workspaceMountPaths = new Map<string, ReadonlyArray<string>>();

/** First path segments with at least one announced mount, for the pre-gate. */
const opsFirstSegments = new Set<string>();

function trackMountPaths(
  workspaceId: string,
  paths: ReadonlyArray<string>,
): void {
  workspaceMountPaths.set(workspaceId, [...paths]);
  opsFirstSegments.clear();
  for (const announced of workspaceMountPaths.values()) {
    for (const pattern of announced) {
      const first = pattern.split("/")[1] ?? "";
      if (first !== "" && !first.startsWith(":") && first !== "*") {
        opsFirstSegments.add(first);
      }
    }
  }
}

/**
 * Whether a pathname routes to the ops plane: the `/__vent/` prefix, or a
 * path the workspace's page announced. Announced paths may carry Hono
 * params (`:id` matches one segment, `*` the rest); anything else must
 * match exactly. Unannounced paths keep the GET-only dispatch untouched.
 */
function isOpsPath(pathname: string, workspaceId: string): boolean {
  if (pathname.startsWith(`${OPS_PREFIX}/`)) return true;
  for (const pattern of workspaceMountPaths.get(workspaceId) ?? []) {
    const patternSegments = pattern.split("/");
    const pathSegments = pathname.split("/");
    let matches = patternSegments.length === pathSegments.length;
    for (let index = 0; matches && index < patternSegments.length; index += 1) {
      const segment = patternSegments[index] ?? "";
      if (segment === "*") break;
      if (segment.startsWith(":") && segment.length > 1) continue;
      matches = segment === (pathSegments[index] ?? "");
    }
    if (matches) return true;
  }
  return false;
}

export {
  answer,
  isOpsPath,
  opsFirstSegments,
  trackMountPaths,
  workspaceMountPaths,
};
