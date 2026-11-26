// packages/vent/src/bundle/single_thread_link_state.ts — per-run link state
// (compiler caches, served-URL minting, workspace path resolution) for the
// single-threaded workspace linker.

import { artifactKeyForModule, bundleUrlForArtifactKey } from "../sw/paths.ts";
import type {
  SfcCompilers,
  SingleThreadBundleContext,
} from "./single_thread_context.ts";

const sharedSfcCache: {
  -readonly [K in keyof SfcCompilers]?: SfcCompilers[K];
} = {};

/** Mutable per-`compileWorkspaceModules`-run linker state. */
export interface LinkState {
  readonly ctx: SingleThreadBundleContext;
  readonly sfcCache: { -readonly [K in keyof SfcCompilers]?: SfcCompilers[K] };
  readonly moduleKeys: Map<string, string>;
  readonly usedKeys: Set<string>;
}

export function createLinkState(ctx: SingleThreadBundleContext): LinkState {
  return {
    ctx,
    sfcCache: ctx.toolchain === undefined ? sharedSfcCache : {},
    moduleKeys: new Map<string, string>(),
    usedKeys: new Set<string>(),
  };
}

export function resolveWorkspacePath(
  state: LinkState,
  spec: string,
  importer: string,
): string | null {
  if (Object.hasOwn(state.ctx.files, spec)) return spec;
  const rel = state.ctx.resolveRelative(spec, importer);
  if (rel === null) return null;
  return state.ctx.pickStub(state.ctx.files, rel);
}

// Stable served URL per module path: minted once per compile run so every
// importer names the same URL and the bundler emits each module once.
export function moduleUrlFor(state: LinkState, modulePath: string): string {
  const existing = state.moduleKeys.get(modulePath);
  if (existing !== undefined) return bundleUrlForArtifactKey(existing);
  const key = artifactKeyForModule(modulePath, state.usedKeys);
  state.usedKeys.add(key);
  state.moduleKeys.set(modulePath, key);
  return bundleUrlForArtifactKey(key);
}
