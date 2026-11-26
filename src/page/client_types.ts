// packages/vent/src/page/client_types.ts — public types for the document realm runtime.
//
// Extracted from client.ts without behavior change.

import type {
  Diagnostic,
  PackageProbeResult,
} from "../bundle/compatibility.ts";
import type { WorkspaceAnalyzer } from "../bundle/vent_config.ts";
import type { VentRuntimeGuide } from "../bundle/support_matrix.ts";
import type { TestRunOutcome } from "../agent/test_runner.ts";
import type {
  BundleEngine,
  BundlerMode,
  ResolvedEngine,
} from "../bundle/bundle.ts";
import type { ImportMap } from "../resolve/mod.ts";
import type { WorkspaceSource } from "../opfs/opfs.ts";
import type { ScopedRegistries } from "./scoped_providers.ts";

export interface ConfigInputs {
  readonly files: Readonly<Record<string, string>>;
  readonly map: ImportMap;
  readonly mode: "development" | "production";
}
export interface RebuildTimings {
  readonly readMs: number;
  readonly resolveMs: number;
  readonly configMs: number;
  readonly bundleMs: number;
  readonly hmrMs: number;
  readonly writeMs: number;
  readonly totalMs: number;
}
export interface VentPageClient {
  readonly ready: Promise<void>;
  readonly rebuild: (input?: {
    readonly changedPath?: string;
    readonly silent?: boolean;
  }) => Promise<void>;
  readonly workspaceId: string;
  readonly getBundlerMode: () => BundlerMode;
  readonly setBundlerMode: (mode: BundlerMode) => Promise<void>;
  readonly getEngine: () => BundleEngine;
  readonly setEngine: (engine: BundleEngine) => Promise<void>;
  /** The engine builds resolve to under current isolation. */
  readonly resolvedEngine: () => ResolvedEngine;
  readonly isBundlerLoaded: () => boolean;
  readonly timings: () => RebuildTimings | null;
  readonly workspaceRead: (input: {
    readonly path: string;
  }) => Promise<
    | { readonly path: string; readonly text: string }
    | { readonly path: string; readonly b64: string }
  >;
  readonly workspaceWrite: (
    input:
      | {
          readonly path: string;
          readonly text: string;
          readonly silent?: boolean;
        }
      | {
          readonly path: string;
          readonly b64: string;
          readonly silent?: boolean;
        },
  ) => Promise<{
    readonly path: string;
    readonly bytes: number;
  }>;
  readonly workspaceList: (input: Record<string, never>) => Promise<{
    readonly paths: ReadonlyArray<string>;
  }>;
  readonly workspaceRemove: (input: {
    readonly path: string;
    /** Skip the rebuild: a batch applies every change, then rebuilds once. */
    readonly silent?: boolean;
  }) => Promise<{
    readonly path: string;
    readonly removed: boolean;
  }>;
  readonly workspaceRename: (input: {
    readonly from: string;
    readonly to: string;
  }) => Promise<{
    readonly from: string;
    readonly to: string;
    readonly bytes: number;
  }>;
  readonly modeGet: (input: Record<string, never>) => Promise<{
    readonly mode: "development" | "production";
  }>;
  readonly modeSet: (input: {
    readonly mode: "development" | "production";
  }) => Promise<{
    readonly mode: "development" | "production";
  }>;
  readonly environmentGet: (input: Record<string, never>) => Promise<{
    readonly values: Readonly<Record<string, string>>;
  }>;
  readonly envGet: (input: { readonly name: string }) => Promise<{
    readonly value: string | null;
  }>;
  readonly diagQuery: (input: Record<string, never>) => Promise<{
    readonly diagnostics: ReadonlyArray<Diagnostic>;
  }>;
  readonly diagIngress: (input: {
    readonly diagnostics: ReadonlyArray<Diagnostic>;
    readonly generation?: number;
    readonly replace?:
      | { readonly source: string; readonly path?: string | undefined }
      | undefined;
  }) => Promise<{ readonly received: number }>;
  readonly registerAnalyzer: (analyzer: WorkspaceAnalyzer) => () => void;
  readonly diagnoseBuffer: (input: {
    readonly path: string;
    readonly text: string;
  }) => Promise<ReadonlyArray<Diagnostic>>;
  readonly onDiagnosticsChange: (
    listener: (diagnostics: ReadonlyArray<Diagnostic>) => void,
  ) => () => void;
  readonly resolveRemove: (input: {
    readonly specs: ReadonlyArray<string>;
  }) => Promise<{
    readonly pruned: ReadonlyArray<string>;
  }>;
  readonly resolveAdd: (input: { readonly spec: string }) => Promise<{
    readonly added: string;
    readonly missing: ReadonlyArray<string>;
    readonly compatibility: PackageProbeResult;
  }>;
  readonly resolveProbe: (input: {
    readonly spec: string;
  }) => Promise<PackageProbeResult>;
  readonly capabilitiesGet: (
    input: Record<string, never>,
  ) => Promise<VentRuntimeGuide>;
  readonly testDiscover: (input: Record<string, never>) => Promise<{
    readonly tests: ReadonlyArray<string>;
  }>;
  readonly testRun: (input: {
    readonly files?: ReadonlyArray<string>;
  }) => Promise<TestRunOutcome>;
  readonly taskSubmit: (input: {
    readonly kind: string;
    readonly payload?: unknown;
  }) => Promise<{
    readonly taskId: string;
  }>;
  readonly taskPoll: (input: { readonly taskId: string }) => Promise<{
    readonly status: "queued" | "running" | "done" | "failed" | "cancelled";
    readonly result?: unknown;
  }>;
  readonly taskCancel: (input: { readonly taskId: string }) => Promise<{
    readonly cancelled: boolean;
  }>;
}

export interface VentClientOptions {
  readonly mode?: "development" | "production";
  readonly bundler?: BundlerMode;
  readonly engine?: BundleEngine;
  readonly workspaceId?: string;
  /**
   * Where the workspace lives for this session.
   *
   * `"opfs"` is the flagship: the workspace survives reload and is shared by
   * every frame on the origin. `"memory"` is an embed's: the store lives in
   * this document and the worker, and the session ends with the page.
   */
  readonly storage?: "memory" | "opfs";
  readonly source?: WorkspaceSource;
  readonly fetch?: (url: string) => Promise<string>;
  readonly env?: {
    readonly values: Readonly<Record<string, string>>;
    readonly expose?: ReadonlyArray<string>;
    readonly secrets?: ReadonlyArray<string>;
  };
  /**
   * Host-provided modules, keyed by bare specifier. Entries resolve before
   * workspace files and the registry, and never reach the network: a host
   * injects runtime modules without registry publishes or network fetches.
   */
  readonly virtualModules?: Readonly<Record<string, string>>;
  /**
   * Optional scope/package registry overrides (`{ "@scope": "http://localhost:4874" }`),
   * resolved through JSPM's `customProviders` while public dependencies still
   * resolve from the primary CDN provider.
   */
  readonly scopedRegistries?: ScopedRegistries | undefined;
}

declare global {
  var __ventSource: WorkspaceSource | undefined;
  var __ventSnapshotUrl: string | undefined;
  var __ventEnv:
    | {
        readonly values: Readonly<Record<string, string>>;
        readonly expose?: ReadonlyArray<string>;
        readonly secrets?: ReadonlyArray<string>;
      }
    | undefined;
}

export type TaskState = {
  readonly status: "queued" | "running" | "done" | "failed" | "cancelled";
  readonly result?: unknown;
  readonly abort?: AbortController;
};
