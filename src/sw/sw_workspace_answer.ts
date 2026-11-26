// packages/vent/src/sw/sw_workspace_answer.ts — workspace answers.
//
// Extracted verbatim from sw.ts (via sw_workspace.ts): HTML transforms
// and the workspace/runtime upstream responders.

import {
  DIST_URL_PREFIX,
  IMPORTMAP_OPFS_PATH,
  classifyWorkspacePath,
  entryNameForModulePath,
  opfsPathForBundleUrl,
  rewriteHtmlModuleScripts,
} from "./paths.ts";
import { errorResponse, RUNTIME_CACHE, withIsolation } from "./sw_lifecycle.ts";
import {
  contentTypeOf,
  readOpfsBytes,
  readOpfsText,
  resolveRequestWorkspaceId,
} from "./sw_workspace.ts";

async function transformWorkspaceHtml(
  html: string,
  workspaceId: string,
): Promise<string> {
  const importMapJson = await readOpfsText(IMPORTMAP_OPFS_PATH, workspaceId);
  const importMapTag =
    importMapJson !== null && !html.includes('type="importmap"')
      ? `<script type="importmap">${importMapJson}</script>`
      : "";
  const bundleUrlFor = (entryName: string): string => {
    const base = `${DIST_URL_PREFIX}${entryName}.js`;
    return workspaceId === ""
      ? base
      : `${base}?id=${encodeURIComponent(workspaceId)}`;
  };
  const withRuntime = html.includes("/vent/vent.js")
    ? importMapTag === ""
      ? html
      : html.replace(
          `<script type="module" src="/vent/vent.js"></script>`,
          `${importMapTag}<script type="module" src="/vent/vent.js"></script>`,
        )
    : html.includes("</head>")
      ? html.replace(
          "</head>",
          `${importMapTag}<script type="module" src="/vent/vent.js"></script></head>`,
        )
      : `${importMapTag}<script type="module" src="/vent/vent.js"></script>${html}`;
  const rewrittenScripts = rewriteHtmlModuleScripts(withRuntime, (src) =>
    bundleUrlFor(entryNameForModulePath(src)),
  );
  if (
    rewrittenScripts.rewroteCount > 0 ||
    rewrittenScripts.html.includes(DIST_URL_PREFIX)
  ) {
    return rewrittenScripts.html;
  }
  const fallbackBundleUrl = bundleUrlFor("app");
  return rewrittenScripts.html.includes("</body>")
    ? rewrittenScripts.html.replace(
        "</body>",
        `<script type="module" src="${fallbackBundleUrl}"></script></body>`,
      )
    : `${rewrittenScripts.html}<script type="module" src="${fallbackBundleUrl}"></script>`;
}

async function answerUpstream(
  request: Request,
  missingMessage: string,
): Promise<Response> {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const upstream = await fetch(request);
    if (upstream.ok) {
      await cache.put(request, upstream.clone());
    }
    return upstream;
  } catch {
    const cached = await cache.match(request);
    if (cached !== undefined) return cached;
    return errorResponse(404, missingMessage);
  }
}

async function answerWorkspace(
  request: Request,
  clientId: string,
  resultingClientId = "",
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = decodeURIComponent(url.pathname);
  const workspaceId = await resolveRequestWorkspaceId(
    request,
    clientId,
    resultingClientId,
  );
  switch (classifyWorkspacePath(pathname).kind) {
    case "bundle": {
      const opfsPath = opfsPathForBundleUrl(pathname);
      if (opfsPath === null) return errorResponse(400, "invalid bundle path");
      const bytes = await readOpfsBytes(opfsPath, workspaceId);
      if (bytes === null) return errorResponse(404, "unknown bundle");
      return new Response(bytes.slice(), {
        status: 200,
        headers: withIsolation(
          new Headers({
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          }),
        ),
      });
    }
    case "index": {
      const html = await readOpfsText("index.html", workspaceId);
      if (html === null) return answerUpstream(request, "no workspace");
      const rewritten = await transformWorkspaceHtml(html, workspaceId);
      return new Response(rewritten, {
        status: 200,
        headers: withIsolation(
          new Headers({ "content-type": "text/html; charset=utf-8" }),
        ),
      });
    }
    case "invalid":
      return pathname.startsWith(DIST_URL_PREFIX)
        ? errorResponse(400, "invalid bundle path")
        : errorResponse(400, "invalid path");
    case "file": {
      const workspacePath = pathname.slice(1);
      if (workspacePath.includes(".."))
        return errorResponse(400, "invalid path");
      if (workspacePath.endsWith(".html")) {
        const html = await readOpfsText(workspacePath, workspaceId);
        if (html !== null) {
          const rewritten = await transformWorkspaceHtml(html, workspaceId);
          return new Response(rewritten, {
            status: 200,
            headers: withIsolation(
              new Headers({ "content-type": "text/html; charset=utf-8" }),
            ),
          });
        }
      }
      const direct = await readOpfsBytes(workspacePath, workspaceId);
      const bytes =
        direct ?? (await readOpfsBytes(`public/${workspacePath}`, workspaceId));
      if (bytes === null) {
        // Non-OPFS origin routes (such as host shells or snapshot endpoints)
        // are answered by the origin when online and cached for offline reload.
        return answerUpstream(request, "unknown path");
      }
      return new Response(bytes.slice(), {
        status: 200,
        headers: withIsolation(
          new Headers({ "content-type": contentTypeOf(workspacePath) }),
        ),
      });
    }
  }
}

async function answerRuntime(request: Request): Promise<Response> {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const upstream = await fetch(request);
    if (upstream.ok) {
      await cache.put(request, upstream.clone());
    }
    return upstream;
  } catch {
    const cached = await cache.match(request);
    if (cached !== undefined) return cached;
    return errorResponse(503, "runtime asset unavailable offline");
  }
}

export {
  answerRuntime,
  answerUpstream,
  answerWorkspace,
  transformWorkspaceHtml,
};
