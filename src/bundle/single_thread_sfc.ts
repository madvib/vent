// packages/vent/src/bundle/single_thread_sfc.ts — `.vue` / `.svelte`
// single-file component compilation on the main thread.

import {
  isSvelteCompiler,
  isVueCompiler,
  normalizeRegistryUrl,
  type SfcCompilers,
  type SfcCompilerKind,
  type SingleThreadBundleContext,
} from "./single_thread_context.ts";
import {
  appendSvelteHmrState,
  defaultSvelteCompilerUrl,
  loadSvelteCompilerBundle,
} from "./single_thread_svelte.ts";

/** The SFC compiler kind for an SFC path; `null` when not an SFC path. */
export function sfcKindForPath(path: string): SfcCompilerKind | null {
  if (path.endsWith(".vue")) return "vue";
  if (path.endsWith(".svelte")) return "svelte";
  return null;
}

// In-flight SFC compiler loads by kind + resolved bundle URL:
// `compileWorkspaceModules` compiles every module path, and concurrent
// `.vue` / `.svelte` modules must join one load — two simultaneous 800KB
// data-URL `import()`s of the same bundle wedge module instantiation and
// the boot never resolves (intermittent ~50% hang, zero diagnostics).
// Deleted on settle; failures never poison. Joiners re-check the compiler
// shape (`in` narrowing, no casts): the key's kind prefix guarantees it.
const compilerLoads = new Map<
  string,
  Promise<
    NonNullable<SfcCompilers["vue"]> | NonNullable<SfcCompilers["svelte"]>
  >
>();

/**
 * Appends the Vue HMR block to `compileScript` output. Rewrites the
 * trailing `export default <expr>;` to a named const via a last-occurrence
 * splice (no name capture: `compileScript` emits object literals, not
 * identifiers, for `<script setup>`), then registers the record and a
 * self-accept that reloads through the dev build's self-installed
 * `__VUE_HMR_RUNTIME__` (browser ESM builds export no `createRecord` —
 * the dev build installs the runtime on import). The appended
 * `import.meta.hot.accept(` flows through the post-SFC hot-rewrite
 * identically to user code. No `export default` (SFC without a default
 * export): returns the code unmodified and the edit takes the remount
 * fallback. Exported for unit tests; the browser suite proves the bytes.
 *
 * When `renderName` is set, the callback prefers `rerender` (template-only
 * update, instance state preserved) whenever the fresh render differs and
 * the script did not: the compiler splits template from script (below), so
 * a template-only edit ships an identical script and a new render. A
 * changed script — or a missing/identical render — takes `reload` (state
 * resets), which is always correct.
 */
export function appendVueHmrBlock(
  compiled: string,
  id: string,
  renderName?: string,
): string {
  const at = compiled.lastIndexOf("export default ");
  if (at === -1) return compiled;
  const head = compiled.slice(0, at);
  const tail = compiled.slice(at + "export default ".length);
  const hmrId = JSON.stringify(id);
  // The self-accept callback receives the fresh module namespace directly
  // (`applySelf` calls `cb(fresh)` — not Vite's `{ module }` wrapper), so
  // the reload takes `fresh.default` as the new component record.
  // `__hmrId` on the definition is what makes the dev build's
  // `mountComponent` register live instances into the record; without it
  // `reload` finds zero instances and silently no-ops.
  const accept =
    renderName === undefined
      ? `import.meta.hot.accept((fresh) => {\n  __VUE_HMR_RUNTIME__.reload(${hmrId}, fresh.default);\n});\n`
      : `import.meta.hot.accept((fresh) => {\n  const next = fresh.${renderName};\n  if (typeof next === "function" && next !== ${renderName}) {\n    __VUE_HMR_RUNTIME__.rerender(${hmrId}, next);\n  } else {\n    __VUE_HMR_RUNTIME__.reload(${hmrId}, fresh.default);\n  }\n});\n`;
  return (
    `${head}const __ventSfc = ${tail}\nexport default __ventSfc;\n` +
    `__ventSfc.__hmrId = ${hmrId};\n` +
    `__VUE_HMR_RUNTIME__.createRecord(${hmrId}, __ventSfc);\n` +
    accept
  );
}

/**
 * Compiles `.vue` / `.svelte` single-file components on the main thread.
 * Foreign `vent.config.ts` plugins stay unevaluated when Rolldown cannot
 * run, so the fallback loads the workspace's own compilers (already in
 * `dependencies`) as plain ESM and runs the same transform the config
 * plugin would. `<style>` blocks are dropped: starters carry none.
 */
export async function compileSfcModule(
  kind: SfcCompilerKind,
  code: string,
  id: string,
  ctx: SingleThreadBundleContext,
  cache: { -readonly [K in keyof SfcCompilers]?: SfcCompilers[K] },
): Promise<string> {
  if (kind === "vue") {
    let compiler = cache.vue;
    if (compiler === undefined) {
      // The compiler rides `vue/compiler-sfc` (a subpath of the `vue`
      // package, with a browser ESM build): official `@vitejs/plugin-vue`
      // resolves it the same way, via `vue` in the dependency tree.
      // Re-export stubs are followed by the resolver, so the URL always
      // imports cleanly; its own imports are relative (self-contained).
      const url = await ctx.resolveRegistryId("vue/compiler-sfc", id);
      if (url === null) {
        throw new Error(`${id}: cannot resolve vue/compiler-sfc`);
      }
      const key = `vue:${normalizeRegistryUrl(url)}`;
      const inFlight = compilerLoads.get(key);
      if (inFlight !== undefined) {
        const loaded = await inFlight;
        if (
          !("parse" in loaded) ||
          typeof loaded.parse !== "function" ||
          typeof loaded.compileScript !== "function"
        ) {
          throw new Error(`${id}: vue/compiler-sfc has no parse/compileScript`);
        }
        compiler = loaded;
      } else {
        const load = (async (): Promise<NonNullable<SfcCompilers["vue"]>> => {
          const mod: unknown = await import(normalizeRegistryUrl(url));
          if (!isVueCompiler(mod)) {
            throw new Error(
              `${id}: vue/compiler-sfc has no parse/compileScript`,
            );
          }
          return mod;
        })();
        compilerLoads.set(key, load);
        try {
          compiler = await load;
        } finally {
          compilerLoads.delete(key);
        }
      }
      cache.vue = compiler;
    }
    const { descriptor } = compiler.parse(code, { filename: id });
    // Split template from script so template-only edits preserve instance
    // state: `compileTemplate` emits a standalone `render` (wired onto the
    // component below), and the HMR callback `rerender`s when only it
    // changed. Falls back to the inlined single unit (reload path, state
    // resets) when there is no template, no `compileTemplate` export, or
    // the split compile throws — always correct, never a build failure.
    const separate =
      descriptor.template !== null &&
      descriptor.template !== undefined &&
      typeof compiler.compileTemplate === "function";
    if (!separate) {
      const compiled = compiler.compileScript(descriptor, {
        id,
        inlineTemplate: true,
      }).content;
      return appendVueHmrBlock(compiled, id);
    }
    try {
      const scripted = compiler.compileScript(descriptor, {
        id,
        inlineTemplate: false,
      });
      const compileTemplate = compiler.compileTemplate;
      if (typeof compileTemplate !== "function") throw new Error("no template");
      const rendered = compileTemplate({
        source: descriptor.template?.content ?? "",
        filename: id,
        id,
        compilerOptions: {
          bindingMetadata: scripted.bindings,
          mode: "module",
        },
      }).code;
      const renderBody = rendered
        .replace(/^import\s[^;]+;\s*/m, "")
        .replace(/export\s+function\s+render\s*\(/, "function __ventRender(");
      const spliced = appendVueHmrBlock(scripted.content, id, "__ventRender");
      return `${renderBody}\n${spliced.replace(
        "__ventSfc.__hmrId = ",
        "__ventSfc.render = __ventRender;\n__ventSfc.__hmrId = ",
      )}\nexport { __ventRender };\n`;
    } catch {
      const compiled = compiler.compileScript(descriptor, {
        id,
        inlineTemplate: true,
      }).content;
      return appendVueHmrBlock(compiled, id);
    }
  }
  let compiler = cache.svelte;
  if (compiler === undefined) {
    const compilerUrl =
      ctx.toolchain?.svelteCompiler ?? defaultSvelteCompilerUrl(ctx);
    if (compilerUrl === null || compilerUrl === undefined) {
      throw new Error(`${id}: cannot determine svelte version`);
    }
    const key = `svelte:${compilerUrl}`;
    const inFlight = compilerLoads.get(key);
    if (inFlight !== undefined) {
      const loaded = await inFlight;
      if (!("compile" in loaded) || typeof loaded.compile !== "function") {
        throw new Error(`${id}: svelte/compiler has no compile`);
      }
      compiler = loaded;
    } else {
      const load = (async (): Promise<NonNullable<SfcCompilers["svelte"]>> => {
        const bundled = await loadSvelteCompilerBundle(compilerUrl, ctx);
        const mod: unknown = await import(bundled);
        if (!isSvelteCompiler(mod)) {
          throw new Error(`${id}: svelte/compiler has no compile`);
        }
        return mod;
      })();
      compilerLoads.set(key, load);
      try {
        compiler = await load;
      } finally {
        compilerLoads.delete(key);
      }
    }
    cache.svelte = compiler;
  }
  // `hmr: true` emits the official `$.hmr()` wrapper plus a guarded
  // `import.meta.hot.accept((module) => …)` block; `appendSvelteHmrState`
  // snapshots and restores top-level `$state(...)` signals across `$.hmr`
  // component swaps so template/markup edits preserve live state like Vue.
  return appendSvelteHmrState(
    compiler.compile(code, { filename: id, dev: true, hmr: true }).js.code,
  );
}
