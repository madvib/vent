// packages/vent/src/bundle/single_thread_link_resolve.ts — virtual-module
// compilation and import-specifier resolution for the single-threaded
// workspace linker.

import { classifySpecifier } from "./compatibility.ts";
import { mapNodeModulesClimb } from "./assets.ts";
import {
  renderVirtualNodeFsModule,
  renderVirtualNodeFsPromisesModule,
  resolveVirtualNodeFs,
  VIRTUAL_NODE_FS_ID,
  VIRTUAL_NODE_FS_PROMISES_ID,
} from "./node_vfs.ts";
import { NODE_PROCESS_URL, renderNodeProcessShim } from "./node_process.ts";
import type { SingleThreadBundleContext } from "./single_thread_context.ts";
import {
  cssInjectionModule,
  fetchRegistryText,
  toDataModuleUrl,
  transpileTsx,
} from "./single_thread_scan.ts";
import {
  moduleUrlFor,
  resolveWorkspacePath,
  type LinkState,
} from "./single_thread_link_state.ts";

/** Refuses a module whose lowering invented a bare `react` import the workspace never declared. */
export function refuseMissingReactRuntime(
  ctx: SingleThreadBundleContext,
  id: string,
): never {
  const message = `${id}: JSX lowering needs the react runtime but react is not declared`;
  ctx.diagnostics.push({
    path: id,
    severity: "error",
    code: "missing-compiler",
    message,
  });
  ctx.onRefused();
  throw new Error(message);
}

export function compileVirtualModule(
  ctx: SingleThreadBundleContext,
  reactWorkspace: boolean,
  spec: string,
  code: string,
): string {
  if (spec.endsWith(".css")) {
    return cssInjectionModule(spec, ctx.scopeCss(code));
  }
  // Virtual modules skip Refresh instrumentation (no stable module id for
  // family keys; they re-evaluate wholesale on every rebuild anyway):
  // sucrase classic here, Rolldown's built-in jsx:automatic on the worker
  // path. Real `.jsx`/`.tsx` files take the framework transform in
  // `compileModule` (workspace-resolved toolchain, gate-safe by
  // construction).
  let js = transpileTsx(code);
  if (
    /\bReact\.createElement\b/.test(js) &&
    !/\bimport\s+React\b|\bconst\s+React\b|\bfunction\s+React\b/.test(js)
  ) {
    // A lowering must not introduce a bare import the workspace never
    // declared: the classic transform's `React.createElement` without a
    // `react` dependency means the framework transform failed to run.
    // (Corpus row `vite-solid`: the sucrase fallback emitted the call the
    // preset would have compiled away, then a phantom import shipped it.)
    if (!reactWorkspace) {
      refuseMissingReactRuntime(ctx, spec);
    }
    js = `import React from "react";\n${js}`;
  }
  return js;
}

export async function resolveSpec(
  state: LinkState,
  modulePath: string,
  reactWorkspace: boolean,
  spec: string,
): Promise<string> {
  const ctx = state.ctx;
  const virtual = ctx.virtualModules?.[spec];
  if (virtual !== undefined) {
    return toDataModuleUrl(
      compileVirtualModule(ctx, reactWorkspace, spec, virtual),
      ctx.base64Encode,
    );
  }
  const vfsId = resolveVirtualNodeFs(spec);
  if (vfsId === VIRTUAL_NODE_FS_ID) {
    return toDataModuleUrl(
      renderVirtualNodeFsModule(ctx.files, { configContext: false }),
      ctx.base64Encode,
    );
  }
  if (vfsId === VIRTUAL_NODE_FS_PROMISES_ID) {
    return toDataModuleUrl(
      renderVirtualNodeFsPromisesModule(),
      ctx.base64Encode,
    );
  }
  const verdict = classifySpecifier(spec, modulePath);
  if (verdict.kind === "polyfill") {
    if (verdict.url === NODE_PROCESS_URL) {
      return toDataModuleUrl(renderNodeProcessShim(ctx.mode), ctx.base64Encode);
    }
    return verdict.url;
  }
  if (verdict.kind === "refused") {
    ctx.onRefused();
    ctx.diagnostics.push(verdict.diagnostic);
    throw new Error(verdict.diagnostic.message);
  }
  const local = resolveWorkspacePath(state, spec, modulePath);
  if (local !== null) {
    // Reference, not bytes: the importer names the child's served
    // URL; the worklist below compiles every minted module. No
    // recursion here — awaiting the child would recurse synchronously
    // into cycles and blow the stack. Inlining was exponential anyway.
    return moduleUrlFor(state, local);
  }
  // A `node_modules/` climb names a registry file in workspace
  // clothing: try its bare remainder before the registry, then let
  // the normal unresolved/relative fallthrough below judge the rest.
  const climbed = mapNodeModulesClimb(spec, modulePath);
  const regUrl = await ctx.resolveRegistryId(climbed ?? spec, modulePath);
  if (regUrl !== null) {
    const normalized = regUrl.startsWith("https://esm.sh/*")
      ? `https://esm.sh/${regUrl.slice("https://esm.sh/*".length)}`
      : regUrl;
    // Registry stylesheets compile to injection modules, mirroring
    // the worker path's `vent-registry` load hook: a raw CSS URL in
    // a module position MIME-fails in the child. Fetch + wrap;
    // fetch failure falls through to the URL (the child reports it).
    const cssPath = normalized.split("?")[0] ?? normalized;
    if (cssPath.endsWith(".css")) {
      try {
        const css = await fetchRegistryText(normalized);
        return toDataModuleUrl(
          cssInjectionModule(normalized, ctx.scopeCss(css)),
          ctx.base64Encode,
        );
      } catch {
        return normalized;
      }
    }
    return normalized;
  }
  if (
    !spec.startsWith("./") &&
    !spec.startsWith("../") &&
    !spec.startsWith("/") &&
    !spec.includes("://")
  ) {
    if (!ctx.jobUnresolved.includes(spec)) ctx.jobUnresolved.push(spec);
  } else if (spec.startsWith("./") || spec.startsWith("../")) {
    // A workspace-relative import with no local target and no
    // registry answer is a refusal, not a passthrough: leaving the
    // specifier verbatim produces a bundle that fails in the child
    // with a realm error instead of a workspace diagnostic.
    ctx.onRefused();
    ctx.diagnostics.push({
      path: modulePath,
      severity: "error",
      code: "resolve-error",
      message: `could not resolve ${spec} from ${modulePath}`,
    });
    throw new Error(`could not resolve ${spec} from ${modulePath}`);
  }
  return spec;
}
