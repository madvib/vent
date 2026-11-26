// packages/vent/src/bundle/single_thread_context.ts — shared types and tiny
// helpers for the single-threaded bundler pipeline (`single_thread_*.ts`).

import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import type { Diagnostic } from "./compatibility.ts";

export interface SingleThreadBundleContext {
  readonly entry: string;
  readonly files: Readonly<Record<string, string>>;
  readonly userPlugins: ReadonlyArray<RolldownPlugin>;
  readonly envTransform: (code: string, id: string) => string | null;
  readonly resolveRegistryId: (
    source: string,
    importer: string | undefined,
  ) => Promise<string | null>;
  readonly scopeCss: (css: string) => string;
  readonly resolveRelative: (
    source: string,
    importer: string | undefined,
  ) => string | null;
  readonly pickStub: (
    files: Readonly<Record<string, string>>,
    candidate: string,
  ) => string | null;
  readonly base64Encode: (bytes: Uint8Array) => string;
  readonly mode: "development" | "production";
  readonly diagnostics: Array<Diagnostic>;
  readonly jobUnresolved: Array<string>;
  readonly onRefused: () => void;
  readonly virtualModules?: Readonly<Record<string, string>>;
  readonly toolchain?: ToolchainSource;
}

/**
 * Optional host-injected compiler overrides (e.g. a mirrored Svelte compiler).
 * Framework JSX transforms belong in workspace plugins (`vent.config.ts` /
 * `vite.config.ts`), never hardcoded in Vent.
 */
export interface ToolchainSource {
  /** Full `compiler.bundle.mjs` URL — always per-workspace; no default. */
  readonly svelteCompiler?: string;
}

export type SfcCompilerKind = "vue" | "svelte";

/** The `parse` descriptor surface `compileSfcModule` reads. */
export interface SfcDescriptor {
  readonly scriptSetup?: { readonly content: string } | null;
  readonly script?: { readonly content: string } | null;
  readonly template?: { readonly content: string } | null;
}

export interface SfcCompilers {
  readonly vue?: {
    readonly parse: (
      code: string,
      options: { readonly filename: string },
    ) => { readonly descriptor: SfcDescriptor };
    readonly compileScript: (
      descriptor: SfcDescriptor,
      options: { readonly id: string; readonly inlineTemplate: boolean },
    ) => { readonly content: string; readonly bindings?: unknown };
    readonly compileTemplate?: (options: {
      readonly source: string;
      readonly filename: string;
      readonly id: string;
      readonly compilerOptions?: {
        readonly bindingMetadata?: unknown;
        readonly mode?: string;
      };
    }) => { readonly code: string };
  };
  readonly svelte?: {
    readonly compile: (
      code: string,
      options: {
        readonly filename: string;
        readonly dev?: boolean;
        readonly hmr?: boolean;
      },
    ) => { readonly js: { readonly code: string } };
  };
}

/**
 * Every workspace module compiled once, with workspace-local specifiers
 * rewritten to their served `/dist/_mod/…` URLs. `modules` is text by path
 * (linear in graph size); `urls` is the served URL by path. The bundler
 * emits both: the entry under its stable key, the rest under `_mod/`.
 */
export interface LinkedModuleGraph {
  readonly modules: Readonly<Record<string, string>>;
  readonly urls: Readonly<Record<string, string>>;
}

export function fieldOf(value: unknown, key: string | symbol): unknown {
  if (typeof value !== "object" && typeof value !== "function")
    return undefined;
  if (value === null) return undefined;
  let current: unknown = value;
  while (
    typeof current === "function" ||
    (typeof current === "object" && current !== null)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (typeof descriptor.get === "function")
        return descriptor.get.call(value);
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

export function normalizeRegistryUrl(url: string): string {
  return url.startsWith("https://esm.sh/*")
    ? `https://esm.sh/${url.slice("https://esm.sh/*".length)}`
    : url;
}

export function isVueCompiler(
  value: unknown,
): value is NonNullable<SfcCompilers["vue"]> {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof fieldOf(value, "parse") === "function" &&
    typeof fieldOf(value, "compileScript") === "function"
  );
}

export function isSvelteCompiler(
  value: unknown,
): value is NonNullable<SfcCompilers["svelte"]> {
  if (typeof value !== "object" || value === null) return false;
  return typeof fieldOf(value, "compile") === "function";
}

/** `true` when the workspace declares `name` in dependencies. */
export function workspaceDependsOn(
  ctx: SingleThreadBundleContext,
  name: string,
): boolean {
  const text = ctx.files["package.json"];
  if (text === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return false;
    const deps: unknown = fieldOf(parsed, "dependencies");
    if (typeof deps !== "object" || deps === null) return false;
    return typeof fieldOf(deps, name) === "string";
  } catch {
    return false;
  }
}
