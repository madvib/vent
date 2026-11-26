// packages/vent/src/bundle/single_thread_link_module.ts — per-module
// compilation (CSS, asset stubs, SFC, plugins, framework transforms,
// hot-runtime rewrite, specifier linking) for the single-threaded
// workspace linker.

import { assetStub, isAssetStubPath } from "./assets.ts";
import {
  fieldOf,
  workspaceDependsOn,
  type SingleThreadBundleContext,
} from "./single_thread_context.ts";
import {
  cssInjectionModule,
  IMPORT_SPECIFIER_RE,
  transpileTsx,
} from "./single_thread_scan.ts";
import type { LinkState } from "./single_thread_link_state.ts";
import {
  refuseMissingReactRuntime,
  resolveSpec,
} from "./single_thread_link_resolve.ts";
import { compileSfcModule, sfcKindForPath } from "./single_thread_sfc.ts";

export function compileModule(
  state: LinkState,
  modulePath: string,
): Promise<string> {
  const ctx: SingleThreadBundleContext = state.ctx;
  const work = (async (): Promise<string> => {
    if (modulePath.endsWith(".css")) {
      const css = ctx.files[modulePath] ?? "";
      return cssInjectionModule(modulePath, ctx.scopeCss(css));
    }
    // Assets stub to data-URL exports before any transform sees them:
    // raw SVG bytes are valid JSX to sucrase, which compiles them into
    // `React.createElement` calls against a bare `react` import the
    // workspace never declared (the vanilla-template corpus finding).
    if (isAssetStubPath(modulePath)) {
      return assetStub(
        modulePath,
        ctx.files[modulePath] ?? "",
        undefined,
        ctx.base64Encode,
      );
    }
    let code = ctx.files[modulePath] ?? "";
    const sfcKind = sfcKindForPath(modulePath);
    if (sfcKind !== null) {
      code = await compileSfcModule(
        sfcKind,
        code,
        modulePath,
        ctx,
        state.sfcCache,
      );
    }
    for (const plugin of ctx.userPlugins) {
      const transformHook: unknown = fieldOf(plugin, "transform");
      if (typeof transformHook !== "function") continue;
      const out: unknown = await transformHook.call({}, code, modulePath);
      if (typeof out === "string") {
        code = out;
      } else if (typeof out === "object" && out !== null) {
        const resultCode: unknown = fieldOf(out, "code");
        if (typeof resultCode === "string") code = resultCode;
      }
    }
    const envReplaced = ctx.envTransform(code, modulePath);
    if (envReplaced !== null) code = envReplaced;

    // Framework-blind TS/JSX lowering via Sucrase. Frameworks requiring custom
    // JSX transforms (Solid, React Refresh, etc.) supply a `transform` plugin
    // from their workspace `package.json` + `vent.config.ts` / `vite.config.ts`
    // (executed in the plugin loop above).
    const reactWorkspace = workspaceDependsOn(ctx, "react");
    let js = transpileTsx(code);
    if (
      /\bReact\.createElement\b/.test(js) &&
      !/\bimport\s+React\b|\bconst\s+React\b|\bfunction\s+React\b/.test(js)
    ) {
      // Same invariant as the virtual branch: a lowering must not invent
      // a bare import the workspace never declared.
      if (!reactWorkspace) {
        refuseMissingReactRuntime(ctx, modulePath);
      }
      js = `import React from "react";\n${js}`;
    }
    // The hot-runtime rewrite: `import.meta.hot` becomes the page
    // accessor (`globalThis.__ventHot.hotFor(<module id>)`), since the
    // child realm has no Vite client to provide it. Runs on the compiled
    // module (post-plugin, post-JSX) so framework-emitted `import.meta.hot`
    // (Vue/Svelte HMR blocks) rewrites identically to user code. Lazy:
    // module top-level also runs in realms without the prelude.
    if (js.includes("import.meta.hot")) {
      js =
        `const import_meta_hot = globalThis.__ventHot === undefined ? undefined : globalThis.__ventHot.hotFor(${JSON.stringify(modulePath)});\n` +
        js.replace(/\bimport\.meta\.hot\b/g, "import_meta_hot");
    }

    // Shared specifier scan (see IMPORT_SPECIFIER_RE): quote- and
    // semicolon-bounded so side-effect imports never swallow neighbors.
    const matches = [...js.matchAll(IMPORT_SPECIFIER_RE)];
    if (matches.length > 0) {
      const replacements = new Map<string, string>();
      for (const m of matches) {
        const spec = m[2];
        if (spec !== undefined && !replacements.has(spec)) {
          replacements.set(
            spec,
            await resolveSpec(state, modulePath, reactWorkspace, spec),
          );
        }
      }
      js = js.replace(
        IMPORT_SPECIFIER_RE,
        (_full, pre: string, spec: string, post: string) =>
          `${pre}${replacements.get(spec) ?? spec}${post}`,
      );
    }
    return js;
  })();
  return work;
}
