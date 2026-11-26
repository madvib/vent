// packages/vent/src/bundle/single_thread.ts — single-threaded ESM bundler fallback.
//
// `@rolldown/browser` uses WASI threads (`SharedArrayBuffer`), which browsers
// only permit when `self.crossOriginIsolated === true`. When an embed host
// is framed by a third-party page that does not set `COOP`/`COEP` headers,
// the iframe runs with `self.crossOriginIsolated === false`. This module
// compiles TypeScript, JSX, CSS, and relative workspace module graphs on the
// main thread with zero `SharedArrayBuffer` requirement so cross-origin embeds
// work on any host page.
//
// The pipeline lives in `single_thread_*` siblings; this module keeps the
// toolchain port (pinned by source test) and re-exports the public surface
// so existing importers keep working.

export type {
  LinkedModuleGraph,
  SingleThreadBundleContext,
  ToolchainSource,
} from "./single_thread_context.ts";
export {
  collectImportSpecifiers,
  IMPORT_SPECIFIER_RE,
  transpileTsx,
} from "./single_thread_scan.ts";
export { appendVueHmrBlock, sfcKindForPath } from "./single_thread_sfc.ts";
export { compileWorkspaceModules } from "./single_thread_link.ts";
export {
  bundleEntrySingleThreaded,
  inlineModuleClosure,
} from "./single_thread_inline.ts";
