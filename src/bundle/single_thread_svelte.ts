// packages/vent/src/bundle/single_thread_svelte.ts — svelte compiler loading
// and post-compile HMR state helpers for the single-threaded bundler.

import type { SingleThreadBundleContext } from "./single_thread_context.ts";
import { fieldOf } from "./single_thread_context.ts";
import {
  fetchRegistryText,
  IMPORT_SPECIFIER_RE,
  toDataModuleUrl,
} from "./single_thread_scan.ts";

export function appendSvelteHmrState(compiled: string): string {
  if (!compiled.includes("import.meta.hot") || !compiled.includes("$.state(")) {
    return compiled;
  }
  const helper = `const __ventSvelteState = (key, stateFn) => (...args) => {
  const hot = import.meta.hot;
  const saved = hot?.data?.__svelteState;
  const hasSaved = saved !== undefined && Object.prototype.hasOwnProperty.call(saved, key);
  const sig = hasSaved ? stateFn(typeof $.proxy === "function" ? $.proxy(saved[key]) : saved[key]) : stateFn(...args);
  if (hot !== undefined) {
    const signals = (hot.data.__svelteSignals ??= {});
    signals[key] = sig;
  }
  return sig;
};\n`;
  const withState = compiled.replace(
    /\b(let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\$\.state\(/g,
    (_match, kw: string, ident: string) =>
      `${kw} ${ident} = __ventSvelteState(${JSON.stringify(ident)}, $.state)(`,
  );
  const withDispose = withState.replace(
    "if (import.meta.hot) {",
    `if (import.meta.hot) {
  import.meta.hot.dispose((data) => {
    const signals = data.__svelteSignals;
    if (signals !== undefined) {
      const next = (data.__svelteState ??= {});
      for (const [k, s] of Object.entries(signals)) {
        try { next[k] = typeof $.untrack === "function" ? $.untrack(() => $.get(s)) : $.get(s); } catch {}
      }
    }
  });`,
  );
  return `${helper}${withDispose}`;
}

/**
 * Loads the svelte compiler from esm.sh's prebuilt `compiler.bundle.mjs`,
 * pinned to the workspace's svelte version. The bundle is a single
 * self-contained file; the jspm.io multi-chunk graph cannot link into
 * data/blob URLs because its internal chunks import the package root,
 * which re-exports them — a cycle member's URL cannot exist until its own
 * rewrite completes, so the link hangs forever. The bundle's only imports
 * are `/node/process.mjs` and `/node/buffer.mjs`, rewritten here to tiny
 * inline shims (the compiler reads `process.env.NODE_ENV` and `Buffer`
 * for version sniffing only).
 */
export async function loadSvelteCompilerBundle(
  compilerUrl: string,
  ctx: SingleThreadBundleContext,
): Promise<string> {
  const code = await fetchRegistryText(compilerUrl);
  const linked = code.replace(
    IMPORT_SPECIFIER_RE,
    (_full, pre: string, spec: string, post: string) => {
      if (spec === "/node/process.mjs" || spec === "/node/buffer.mjs") {
        const shim =
          spec === "/node/process.mjs"
            ? `export default { env: { NODE_ENV: "production" }, versions: {}, argv: [] };\n`
            : `export const Buffer = globalThis.Buffer ?? { from: (x) => new TextEncoder().encode(String(x)), alloc: (n) => new Uint8Array(n), isBuffer: (x) => x instanceof Uint8Array };\nexport default Buffer;\n`;
        return `${pre}${toDataModuleUrl(shim, ctx.base64Encode)}${post}`;
      }
      return `${pre}${spec}${post}`;
    },
  );
  return toDataModuleUrl(linked, ctx.base64Encode);
}

/**
 * The default svelte compiler URL, pinned to the workspace's svelte
 * version. Used only when `ctx.toolchain === undefined`; an injected port
 * carries the full compiler URL instead (a static default table cannot
 * hold a per-workspace version). `null` when the version is undeterminable
 * — SFC compile degrades exactly as before.
 */
export function defaultSvelteCompilerUrl(
  ctx: SingleThreadBundleContext,
): string | null {
  const text = ctx.files["package.json"];
  if (text === undefined) return null;
  let version: string | null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const deps: unknown = fieldOf(parsed, "dependencies");
    if (typeof deps !== "object" || deps === null) return null;
    const range: unknown = fieldOf(deps, "svelte");
    if (typeof range !== "string") return null;
    // `5.28.0`, `^5.28.0`, `~5.28.0` all pin the major.minor.patch tail.
    const match = /(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(range);
    version = match?.[1] ?? null;
  } catch {
    return null;
  }
  if (version === null) return null;
  return `https://esm.sh/svelte@${version}/es2022/compiler.bundle.mjs`;
}
