// packages/vent/src/opfs/opfs.ts — the browser's shared OPFS store driver.
//
// One driver, shared by both browser realms the way two processes share a
// disk: the document realm (which edits and bundles) and the Service Worker
// (which serves). No message carries content; neither realm's memory holds
// the workspace.
//
// Per-path write serialization: the browser's writable is exclusive — a
// second `createWritable()` on the same file throws, and the first writer's
// bytes are lost. Concurrent callers in the same realm share one root handle
// reference (memoized per name) and one write queue per (root, path).
/**
 * Whether a path is user workspace source the editor and bundler see.
 * `.git/` internals, `node_modules/`, `vent/` build output, and
 * `appdata/` live in OPFS but are never workspace source. Hosts may pass
 * additional `extraIgnoredPrefixes` for host-private directories.
 */
export function isWorkspaceSourcePath(
  path: string,
  extraIgnoredPrefixes?: ReadonlyArray<string>,
): boolean {
  if (path === "vent.lock.json") return true;
  if (path === "" || path === ".git" || path.startsWith(".git/")) return false;
  if (path === "node_modules" || path.startsWith("node_modules/")) return false;
  if (path === "vent" || path.startsWith("vent/")) return false;
  if (path === "appdata" || path.startsWith("appdata/")) return false;
  if (Array.isArray(extraIgnoredPrefixes)) {
    for (const prefix of extraIgnoredPrefixes) {
      const clean = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
      if (clean !== "" && (path === clean || path.startsWith(`${clean}/`))) {
        return false;
      }
    }
  }
  return true;
}

export type StoreFailureCode =
  "unknown-path" | "illegal-path" | "refused-appdata" | "write-failed";

export interface StoreFailure {
  readonly code: StoreFailureCode;
  readonly path: string;
  readonly message: string;
}

export type StoreResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: StoreFailure };

export interface VfsEvent {
  readonly path: string;
  readonly kind: "write" | "delete";
}

export interface OpfsStore {
  readonly read: (path: string) => Promise<StoreResult<Uint8Array>>;
  readonly readText: (path: string) => Promise<StoreResult<string>>;
  readonly write: (
    path: string,
    content: string | Uint8Array,
  ) => Promise<StoreResult<void>>;
  readonly remove: (path: string) => Promise<StoreResult<void>>;
  readonly list: () => Promise<ReadonlyArray<string>>;
  readonly onChange: (listener: (event: VfsEvent) => void) => () => void;
}

/** The storage roots, by name: one handle reference per name per realm. */
const roots = new Map<string, Promise<FileSystemDirectoryHandle>>();

/**
 * Opens the browser's storage root for a project. Memoizes the directory
 * handle promise per name so concurrent callers in the same realm share the
 * identical handle reference — a queue keyed by any other identity would
 * not serialize their writes.
 */
export async function projectRoot(
  name?: string,
): Promise<FileSystemDirectoryHandle> {
  const key = name ?? "";
  const held = roots.get(key);
  if (held !== undefined) return held;
  const opening = (async (): Promise<FileSystemDirectoryHandle> => {
    const root = await navigator.storage.getDirectory();
    if (name === undefined) return root;
    return root.getDirectoryHandle(name, { create: true });
  })();
  roots.set(key, opening);
  return opening;
}

/**
 * The writes in flight, per root and path. Keyed by the root handle as well
 * as the path, because two handles to the same root are two instances of
 * the same store — and a realm may hold more than one.
 */
const writing = new WeakMap<
  FileSystemDirectoryHandle,
  Map<string, Promise<void>>
>();

/** Why a path is not a workspace path, or undefined when it is one. */
export function pathFault(path: string): string | undefined {
  if (path === "") return "empty";
  if (path.startsWith("/")) return "absolute";
  if (path.includes("\\")) return "backslash";
  if (path.split("/").some((seg) => seg === "" || seg === "." || seg === ".."))
    return "traversal";
  return undefined;
}

/** The store bucket a well-formed path lands in: source or appdata. */
export function isAppdataPath(path: string): boolean {
  return path === "appdata" || path.startsWith("appdata/");
}

function illegalPath(path: string, fault: string): StoreFailure {
  return {
    code: "illegal-path",
    path,
    message: `${path} is not a workspace path: ${fault}`,
  };
}

function refusedAppdata(path: string): StoreFailure {
  return {
    code: "refused-appdata",
    path,
    message: `application data is never stored through source routes: ${path}`,
  };
}

function fieldOf(value: unknown, key: string | symbol): unknown {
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

function isDirectoryHandle(
  handle: FileSystemHandle,
): handle is FileSystemDirectoryHandle {
  return handle.kind === "directory";
}

function isEntryPairs(
  value: unknown,
): value is AsyncIterable<readonly [string, FileSystemHandle]> {
  if (typeof value !== "object" || value === null) return false;
  return typeof fieldOf(value, Symbol.asyncIterator) === "function";
}

function directoryEntries(
  handle: FileSystemDirectoryHandle,
  prefix: string,
): AsyncIterable<readonly [string, FileSystemHandle]> {
  const iterate: unknown = fieldOf(handle, Symbol.asyncIterator);
  if (typeof iterate !== "function") {
    throw new Error(`directory handle for "${prefix}" is not async-iterable`);
  }
  const iterable: unknown = iterate.call(handle);
  if (!isEntryPairs(iterable)) {
    throw new Error(`directory handle for "${prefix}" is not async-iterable`);
  }
  return iterable;
}

/** The store a project's files live in, under the storage root. */
export function createOpfsStore(root: FileSystemDirectoryHandle): OpfsStore {
  const listeners = new Set<(event: VfsEvent) => void>();

  const emit = (event: VfsEvent): void => {
    for (const listener of listeners) listener(event);
  };

  /** The path's directory segments and its file name. */
  const segments = (
    path: string,
  ): { readonly dirs: ReadonlyArray<string>; readonly name: string } => {
    const parts = path.split("/").filter((part) => part !== "");
    const name = parts[parts.length - 1];
    if (parts.length === 0 || name === undefined) {
      throw new Error(`unreachable validated path: ${path}`);
    }
    return { dirs: parts.slice(0, -1), name };
  };

  /** The writes in flight for this root, per path. */
  const queue = (): Map<string, Promise<void>> => {
    let paths = writing.get(root);
    if (paths === undefined) {
      paths = new Map<string, Promise<void>>();
      writing.set(root, paths);
    }
    return paths;
  };

  /** The directory holding a path's file. */
  const dirOf = async (
    path: string,
    create: boolean,
  ): Promise<FileSystemDirectoryHandle> => {
    const { dirs } = segments(path);
    let handle = root;
    for (const part of dirs) {
      handle = await handle.getDirectoryHandle(part, { create });
    }
    return handle;
  };

  /** The file a path names. */
  const fileOf = async (
    path: string,
    create: boolean,
  ): Promise<FileSystemFileHandle> => {
    const { name } = segments(path);
    const dir = await dirOf(path, create);
    return dir.getFileHandle(name, { create });
  };

  /** Writes one file, naming the browser's refusal when it throws. */
  const writeNow = async (
    path: string,
    content: string | Uint8Array,
  ): Promise<StoreResult<void>> => {
    try {
      const fault = pathFault(path);
      if (fault !== undefined) {
        return { ok: false, error: illegalPath(path, fault) };
      }
      if (isAppdataPath(path)) {
        return { ok: false, error: refusedAppdata(path) };
      }
      const file = await fileOf(path, true);
      const writable = await file.createWritable();
      try {
        if (typeof content === "string") {
          await writable.write(content);
        } else {
          const bytes = new Uint8Array(content.length);
          bytes.set(content);
          await writable.write(bytes.buffer);
        }
      } finally {
        await writable.close();
      }
      emit({ path, kind: "write" });
      return { ok: true, value: undefined };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "write-failed",
          path,
          message: `cannot write: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
  };

  /** Every file under a directory, as workspace paths. */
  const walk = async (
    handle: FileSystemDirectoryHandle,
    prefix: string,
  ): Promise<Array<string>> => {
    const out: Array<string> = [];
    const subdirs: Array<Promise<Array<string>>> = [];
    for await (const [name, entry] of directoryEntries(handle, prefix)) {
      const path = prefix === "" ? name : `${prefix}/${name}`;
      if (isDirectoryHandle(entry)) {
        subdirs.push(walk(entry, path));
      } else {
        out.push(path);
      }
    }
    if (subdirs.length > 0) {
      for (const nested of await Promise.all(subdirs)) {
        out.push(...nested);
      }
    }
    return out;
  };

  return {
    read: async (path: string): Promise<StoreResult<Uint8Array>> => {
      const fault = pathFault(path);
      if (fault !== undefined) {
        return { ok: false, error: illegalPath(path, fault) };
      }
      try {
        const file = await fileOf(path, false);
        const blob = await file.getFile();
        const buffer = await blob.arrayBuffer();
        return { ok: true, value: new Uint8Array(buffer) };
      } catch {
        return {
          ok: false,
          error: {
            code: "unknown-path",
            path,
            message: `unknown path: ${path}`,
          },
        };
      }
    },

    readText: async (path: string): Promise<StoreResult<string>> => {
      const fault = pathFault(path);
      if (fault !== undefined) {
        return { ok: false, error: illegalPath(path, fault) };
      }
      try {
        const file = await fileOf(path, false);
        const blob = await file.getFile();
        return { ok: true, value: await blob.text() };
      } catch {
        return {
          ok: false,
          error: {
            code: "unknown-path",
            path,
            message: `unknown path: ${path}`,
          },
        };
      }
    },

    write: async (
      path: string,
      content: string | Uint8Array,
    ): Promise<StoreResult<void>> => {
      // One writer per path at a time. The page writes source and built
      // modules concurrently, and concurrent editor tabs share OPFS —
      // so overlapping writes queue rather than race.
      const paths = queue();
      const previous = paths.get(path) ?? Promise.resolve();
      const next = previous.then(
        () => writeNow(path, content),
        () => writeNow(path, content),
      );
      paths.set(
        path,
        next.then(
          () => undefined,
          () => undefined,
        ),
      );
      return next;
    },

    remove: async (path: string): Promise<StoreResult<void>> => {
      const fault = pathFault(path);
      if (fault !== undefined) {
        return { ok: false, error: illegalPath(path, fault) };
      }
      try {
        const { dirs, name } = segments(path);
        let handle = root;
        for (const part of dirs) {
          handle = await handle.getDirectoryHandle(part);
        }
        await handle.removeEntry(name);
        emit({ path, kind: "delete" });
        return { ok: true, value: undefined };
      } catch {
        return {
          ok: false,
          error: {
            code: "unknown-path",
            path,
            message: `unknown path: ${path}`,
          },
        };
      }
    },

    list: async (): Promise<ReadonlyArray<string>> => {
      const files = await walk(root, "");
      return files.sort();
    },

    onChange: (listener: (event: VfsEvent) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
/** Decodes base64 without node:Buffer — document realm only. */
function base64Decode(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export interface WorkspaceEntry {
  readonly path: string;
  readonly bytes: string | Uint8Array;
}

export type WorkspaceSource = () =>
  | AsyncIterable<WorkspaceEntry>
  | Iterable<WorkspaceEntry>
  | Promise<
      | ReadonlyArray<WorkspaceEntry>
      | Readonly<Record<string, string | Uint8Array>>
    >;

export function fromMemorySource(
  files: Readonly<Record<string, string | Uint8Array>>,
): WorkspaceSource {
  return async () =>
    Object.keys(files)
      .sort()
      .map((path) => ({ path, bytes: files[path] ?? "" }));
}

export function fromSnapshotUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
): WorkspaceSource {
  return async () => {
    const response = await fetchImpl(url);
    if (!response.ok) return [];
    const raw: unknown = await response.json();
    if (typeof raw !== "object" || raw === null || !("files" in raw)) {
      return [];
    }
    const filesObj = raw.files;
    if (typeof filesObj !== "object" || filesObj === null) {
      return [];
    }
    const out: Array<WorkspaceEntry> = [];
    for (const [path, entry] of Object.entries(filesObj)) {
      if (typeof entry === "string") {
        out.push({ path, bytes: entry });
      } else if (
        typeof entry === "object" &&
        entry !== null &&
        "b64" in entry &&
        typeof entry.b64 === "string"
      ) {
        out.push({ path, bytes: base64Decode(entry.b64) });
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  };
}

function isAsyncIterable(
  value: unknown,
): value is AsyncIterable<WorkspaceEntry> {
  return (
    typeof value === "object" && value !== null && Symbol.asyncIterator in value
  );
}

function isEntryIterable(value: unknown): value is Iterable<WorkspaceEntry> {
  return (
    typeof value === "object" && value !== null && Symbol.iterator in value
  );
}

/**
 * Ingests workspace entries from an unopinionated `WorkspaceSource` into OPFS
 * in deterministic sorted order. Paths outside the source bucket (`.git/`,
 * `node_modules/`, traversal, `appdata/`) are skipped or refused.
 */
export async function ingestWorkspaceSource(
  store: OpfsStore,
  source: WorkspaceSource,
): Promise<StoreResult<ReadonlyArray<string>>> {
  const produced = source();
  const entries: Array<WorkspaceEntry> = [];
  if (isAsyncIterable(produced)) {
    for await (const entry of produced) {
      entries.push(entry);
    }
  } else if (isEntryIterable(produced)) {
    for (const entry of produced) {
      entries.push(entry);
    }
  } else {
    const resolved = await produced;
    if (isEntryIterable(resolved)) {
      for (const entry of resolved) {
        entries.push(entry);
      }
    } else {
      for (const [path, bytes] of Object.entries(resolved)) {
        entries.push({ path, bytes });
      }
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const written: Array<string> = [];
  for (const { path, bytes } of entries) {
    const segs = path.split("/");
    if (segs.some((seg) => seg === ".git" || seg === "node_modules")) continue;
    const fault = pathFault(path);
    if (fault !== undefined) {
      return { ok: false, error: illegalPath(path, fault) };
    }
    if (isAppdataPath(path)) {
      return { ok: false, error: refusedAppdata(path) };
    }
    const result = await store.write(path, bytes);
    if (!result.ok) return result;
    written.push(path);
  }
  return { ok: true, value: written };
}
