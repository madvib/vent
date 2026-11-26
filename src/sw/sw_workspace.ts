// packages/vent/src/sw/sw_workspace.ts — workspace OPFS reads.
//
// Extracted verbatim from sw.ts: OPFS reads, content types, workspace
// resolution, and the client workspace registry.

import { swGetClientUrl } from "./sw_lifecycle.ts";

async function readOpfsText(
  path: string,
  workspaceId = "",
): Promise<string | null> {
  try {
    let root = await navigator.storage.getDirectory();
    if (
      workspaceId !== "" &&
      !workspaceId.includes("/") &&
      !workspaceId.includes("..")
    ) {
      try {
        root = await root.getDirectoryHandle(workspaceId);
      } catch {
        return null;
      }
    }
    const parts = path.split("/").filter((part) => part !== "");
    const name = parts[parts.length - 1];
    if (parts.length === 0 || name === undefined) return null;
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(part);
    }
    const file = await dir.getFileHandle(name);
    return await (await file.getFile()).text();
  } catch {
    return null;
  }
}

async function readOpfsBytes(
  path: string,
  workspaceId = "",
): Promise<Uint8Array | null> {
  try {
    let root = await navigator.storage.getDirectory();
    if (
      workspaceId !== "" &&
      !workspaceId.includes("/") &&
      !workspaceId.includes("..")
    ) {
      try {
        root = await root.getDirectoryHandle(workspaceId);
      } catch {
        return null;
      }
    }
    const parts = path.split("/").filter((part) => part !== "");
    const name = parts[parts.length - 1];
    if (parts.length === 0 || name === undefined) return null;
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(part);
    }
    const file = await dir.getFileHandle(name);
    return new Uint8Array(await (await file.getFile()).arrayBuffer());
  } catch {
    return null;
  }
}
function contentTypeOf(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

/** Workspace each controlled client announced via `vent-register-client`. */
const clientWorkspaces = new Map<string, string>();

/**
 * Resolves the workspace a request addresses: explicit `?id=` wins (and
 * binds the client for later), then the client's announced workspace, then
 * the referrer's, then the client's own URL. Navigations without `?id=`
 * address the shared root.
 */
async function resolveRequestWorkspaceId(
  request: Request,
  clientId: string,
  resultingClientId = "",
): Promise<string> {
  const isNavigate = request.mode === "navigate";
  try {
    const fromUrl = new URL(request.url).searchParams.get("id");
    if (fromUrl !== null && fromUrl !== "") {
      const targetClient = isNavigate ? resultingClientId : clientId;
      if (targetClient !== "") clientWorkspaces.set(targetClient, fromUrl);
      return fromUrl;
    }
  } catch {
    /* a malformed URL falls through to the client map */
  }
  // A navigation without `?id=` addresses the root workspace, never the
  // initiator parent frame's workspace.
  if (isNavigate || clientId === "") return "";
  const known = clientWorkspaces.get(clientId);
  if (known !== undefined) return known;
  const referrer = request.referrer;
  if (referrer !== "") {
    try {
      const fromReferrer = new URL(referrer).searchParams.get("id");
      if (fromReferrer !== null && fromReferrer !== "") {
        clientWorkspaces.set(clientId, fromReferrer);
        return fromReferrer;
      }
    } catch {
      /* a malformed referrer falls through to the client lookup */
    }
  }
  try {
    const fromClientUrl = await swGetClientUrl(clientId);
    if (fromClientUrl !== null) {
      const fromClient = new URL(fromClientUrl).searchParams.get("id");
      if (fromClient !== null && fromClient !== "") {
        clientWorkspaces.set(clientId, fromClient);
        return fromClient;
      }
    }
  } catch {
    /* a gone client reads the shared root */
  }
  return "";
}

export {
  clientWorkspaces,
  contentTypeOf,
  readOpfsBytes,
  readOpfsText,
  resolveRequestWorkspaceId,
};
