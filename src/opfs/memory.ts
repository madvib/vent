// packages/vent/src/opfs/memory.ts — the browser-side memory store.
//
// An embed's workspace lives in the document and the worker for the session
// and nowhere else: no storage directory, no restoration on reload, no
// accumulation across workspaces. Full apps keep OPFS; this is the store a
// white-label preview uses.
//
// Same surface and the same failure shapes as `createOpfsStore`, so callers
// cannot tell which driver answers.
import {
  isAppdataPath,
  type OpfsStore,
  pathFault,
  type StoreFailure,
  type StoreResult,
  type VfsEvent,
} from "./opfs.ts";

/** The bytes one memory workspace holds, by path. */
export type MemoryFiles = Map<string, string | Uint8Array>;

function illegal(path: string, fault: string): StoreFailure {
  return {
    code: "illegal-path",
    path,
    message: `${path} is not a workspace path: ${fault}`,
  };
}

function refused(path: string): StoreFailure {
  return {
    code: "refused-appdata",
    path,
    message: `application data is never stored through source routes: ${path}`,
  };
}

function unknown(path: string): StoreFailure {
  return {
    code: "unknown-path",
    path,
    message: `unknown path: ${path}`,
  };
}

/** Validates a path once, so every method starts from a checked value. */
function checked(
  path: string,
):
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: StoreFailure } {
  const fault = pathFault(path);
  if (fault !== undefined) return { ok: false, error: illegal(path, fault) };
  if (isAppdataPath(path)) return { ok: false, error: refused(path) };
  return { ok: true, path };
}

/**
 * A store over a map the caller owns.
 *
 * The map is the workspace: the caller may hand it to the worker as the
 * seed, which is why it is a parameter rather than an internal detail.
 */
export function createMemoryStore(files: MemoryFiles = new Map()): OpfsStore {
  const listeners = new Set<(event: VfsEvent) => void>();
  const emit = (event: VfsEvent): void => {
    for (const listener of listeners) listener(event);
  };

  return {
    read: async (path: string): Promise<StoreResult<Uint8Array>> => {
      const check = checked(path);
      if (!check.ok) return check;
      const held = files.get(check.path);
      if (held === undefined) return { ok: false, error: unknown(check.path) };
      return {
        ok: true,
        value:
          typeof held === "string"
            ? new TextEncoder().encode(held)
            : held.slice(),
      };
    },

    readText: async (path: string): Promise<StoreResult<string>> => {
      const check = checked(path);
      if (!check.ok) return check;
      const held = files.get(check.path);
      if (held === undefined) return { ok: false, error: unknown(check.path) };
      return {
        ok: true,
        value: typeof held === "string" ? held : new TextDecoder().decode(held),
      };
    },

    write: async (
      path: string,
      content: string | Uint8Array,
    ): Promise<StoreResult<void>> => {
      const check = checked(path);
      if (!check.ok) return check;
      files.set(
        check.path,
        typeof content === "string" ? content : content.slice(),
      );
      emit({ path: check.path, kind: "write" });
      return { ok: true, value: undefined };
    },

    remove: async (path: string): Promise<StoreResult<void>> => {
      const check = checked(path);
      if (!check.ok) return check;
      if (!files.delete(check.path)) {
        return { ok: false, error: unknown(check.path) };
      }
      emit({ path: check.path, kind: "delete" });
      return { ok: true, value: undefined };
    },

    list: async (): Promise<ReadonlyArray<string>> => [...files.keys()].sort(),

    onChange: (listener: (event: VfsEvent) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
