// packages/vent/src/bundle/single_thread_inline.ts — entry selection and
// `_mod/` closure inlining over the single-threaded workspace module graph.

import type {
  LinkedModuleGraph,
  SingleThreadBundleContext,
} from "./single_thread_context.ts";
import { toDataModuleUrl } from "./single_thread_scan.ts";
import { compileWorkspaceModules } from "./single_thread_link.ts";

export async function bundleEntrySingleThreaded(
  ctx: SingleThreadBundleContext,
): Promise<string> {
  const graph = await compileWorkspaceModules(ctx);
  const entry = graph.modules[ctx.entry];
  if (entry === undefined) {
    throw new Error(`missing entry module: ${ctx.entry}`);
  }
  return entry;
}

const MOD_URL_RE = /\/dist\/_mod\/[A-Za-z0-9-]+\.js/g;

/**
+ * Inlines a module's `_mod/` closure as nested data URLs: the `_hmr/`
+ * artifact for one module, self-contained for the update client (an
+ * uncontrolled child imports it as a data URL, so every reference must
+ * resolve without a fetch). Recursive: exponential in branching depth,
+ * exactly the old linker's output shape — the `_hmr/` namespace is
+ * best-effort and boundary-gated, and the bundler budgets its bytes
+ * (past the budget the build keeps the entry and drops hot-apply).
+ * Throws on import cycles (a cycle has no finite inline form).
+ */
export function inlineModuleClosure(
  graph: LinkedModuleGraph,
  modulePath: string,
  base64Encode: (bytes: Uint8Array) => string,
): string {
  const pathByUrl = new Map<string, string>();
  for (const [path, url] of Object.entries(graph.urls)) {
    pathByUrl.set(url, path);
  }
  const inline = (path: string, stack: ReadonlyArray<string>): string => {
    if (stack.includes(path)) {
      throw new Error(`cannot inline import cycle at ${path}`);
    }
    const code = graph.modules[path];
    if (code === undefined) {
      throw new Error(`missing module in graph: ${path}`);
    }
    return code.replace(MOD_URL_RE, (url) => {
      const target = pathByUrl.get(url);
      if (target === undefined) return url;
      return toDataModuleUrl(inline(target, [...stack, path]), base64Encode);
    });
  };
  return inline(modulePath, []);
}
