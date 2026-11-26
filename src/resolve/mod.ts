export type ResolveFailureCode =
  | "malformed-spec"
  | "not-declared"
  | "lock-unreadable"
  | "registry-unreachable"
  | "workspace-file-unreadable";

export interface ResolveFailure {
  readonly code: ResolveFailureCode;
  readonly message: string;
  readonly specs?: ReadonlyArray<string>;
}

export type ResolveResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ResolveFailure };

export function resolveFailure(
  code: ResolveFailureCode,
  message: string,
  specs?: ReadonlyArray<string>,
): { readonly ok: false; readonly error: ResolveFailure } {
  return {
    ok: false,
    error: { code, message, ...(specs === undefined ? {} : { specs }) },
  };
}

export type ProviderKind = "esm.sh" | "jspm.io";
export interface Provider {
  readonly kind: ProviderKind;
}
export type ConfigProvider = Provider | "auto";
export type Providers = ReadonlyArray<Provider>;

export interface Pin {
  readonly version: string;
  readonly range?: string;
  readonly entry?: string;
  readonly deps?: Readonly<Record<string, string>>;
  readonly cjs?: boolean;
}

export interface ImportMap {
  readonly imports: Readonly<Record<string, string>>;
  readonly scopes?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface LockShape {
  readonly version: 1;
  readonly provider: string;
  readonly conditions: ReadonlyArray<string>;
  readonly pins: Readonly<Record<string, Pin>>;
  readonly map: ImportMap;
}

export interface Manifest {
  readonly dependencies: Readonly<Record<string, string>>;
}

export interface ParsedSpec {
  readonly name: string;
  readonly range: string | undefined;
}

export interface RegistryPin {
  readonly version: string;
  readonly entry?: string;
  readonly deps: Readonly<Record<string, string>>;
}

export interface Discovery {
  readonly pins: Readonly<Record<string, RegistryPin>>;
  readonly map: ImportMap;
  readonly missing: ReadonlyArray<string>;
  readonly errors: Readonly<Record<string, string>>;
}

export interface Registry {
  discover(specs: ReadonlyArray<string>): Promise<ResolveResult<Discovery>>;
}

export type WorkspaceDocument = "manifest" | "config" | "lock";

export interface WorkspaceFiles {
  read(document: WorkspaceDocument): Promise<ResolveResult<string>>;
  write(
    document: WorkspaceDocument,
    text: string,
  ): Promise<ResolveResult<void>>;
}

export interface SyncOutcome {
  readonly lock: LockShape;
  readonly map: ImportMap;
  readonly missing: ReadonlyArray<string>;
  readonly errors: Readonly<Record<string, string>>;
}

export interface AddOutcome {
  readonly manifest: Manifest;
  readonly lock: LockShape;
  readonly missing: ReadonlyArray<string>;
  readonly errors: Readonly<Record<string, string>>;
}

export interface RemoveOutcome {
  readonly manifest: Manifest;
  readonly lock: LockShape;
  readonly pruned: ReadonlyArray<string>;
}

export interface WorkspaceOutcome {
  readonly lock: LockShape;
  readonly missing: ReadonlyArray<string>;
  readonly discovered: boolean;
  readonly errors: Readonly<Record<string, string>>;
}

export interface RegistryFetcher {
  readonly fetch: (url: string) => Promise<string>;
}

export interface RegistryPlugin {
  readonly name: string;
  readonly resolveId: (
    source: string,
    importer: string | undefined,
  ) => string | null | Promise<string | null>;
  readonly load: (id: string) => Promise<string | null>;
  readonly manifest: (name: string) => Promise<unknown>;
}

export * from "./spec.ts";
export * from "./manifest.ts";
export * from "./lock.ts";
export * from "./sync.ts";
export * from "./registry_plugin.ts";
