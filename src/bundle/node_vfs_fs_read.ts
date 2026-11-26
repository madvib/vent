// packages/vent/src/bundle/node_vfs_fs_read.ts — read-side `node:fs` sandbox operations.

import {
  enoentError,
  escapeError,
  fieldOf,
  normalizeSandboxPath,
} from "./node_vfs_paths.ts";
import { toDisplayPath, type WorkspaceFsCtx } from "./node_vfs_fs_ctx.ts";

export interface FsReadOps {
  readonly existsAt: (raw: unknown) => boolean;
  readonly isDir: (normalized: string) => boolean;
  readonly makeError: (code: "EACCES" | "ENOENT", display: string) => Error;
  readonly missingOrEscape: (raw: unknown) => {
    readonly normalized: string;
  } | null;
  readonly readAt: (raw: unknown, encoding: unknown) => unknown;
  readonly readdirAt: (raw: unknown, options?: unknown) => unknown;
  readonly statAt: (
    raw: unknown,
    options?: unknown,
  ) => Record<string, unknown> | undefined;
  readonly throwSandbox: (raw: unknown) => never;
}

export function createFsReadOps(ctx: WorkspaceFsCtx): FsReadOps {
  const { compilerProbes, configContext, options, store } = ctx;

  const guard = (
    raw: unknown,
  ): { readonly normalized: string; readonly escaped: boolean } =>
    normalizeSandboxPath(raw);

  const missingOrEscape = (
    raw: unknown,
  ): { readonly normalized: string } | null => {
    const slot = guard(raw);
    const display = toDisplayPath(raw);
    if (slot.escaped) {
      if (configContext) return null;
      throw escapeError(display);
    }
    if (
      typeof raw === "string" &&
      configContext &&
      compilerProbes.some((probe) => raw.includes(probe))
    ) {
      return { normalized: "__compiler_probe__" };
    }
    return slot;
  };

  const isDir = (normalized: string): boolean => {
    if (normalized === "") return true;
    const prefix = `${normalized}/`;
    for (const key of store.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  };

  const makeError = (code: "EACCES" | "ENOENT", display: string): Error =>
    code === "EACCES" ? escapeError(display) : enoentError(display);

  const throwSandbox = (raw: unknown): never => {
    const slot = guard(raw);
    const display = toDisplayPath(raw);
    if (slot.escaped && !configContext) throw escapeError(display);
    throw enoentError(`/${slot.normalized}`);
  };

  const existsAt = (raw: unknown): boolean => {
    const slot = guard(raw);
    if (slot.escaped) return false;
    if (slot.normalized === "") return true;
    if (store.has(slot.normalized)) return true;
    return isDir(slot.normalized);
  };

  const readAt = (raw: unknown, encoding: unknown): unknown => {
    const found = missingOrEscape(raw);
    const display = toDisplayPath(raw);
    if (found === null) throw enoentError(display);
    if (found.normalized === "__compiler_probe__") return "";
    const text = store.get(found.normalized);
    if (text === undefined) throw enoentError(display);
    options.onRead?.(found.normalized);
    const encodingField: unknown = fieldOf(encoding, "encoding");
    if (
      encoding === "utf8" ||
      encoding === "utf-8" ||
      encodingField === "utf8" ||
      encodingField === "utf-8"
    ) {
      return text;
    }
    const bytes = new TextEncoder().encode(text);
    const withToString: Uint8Array & {
      toString(enc?: string): string;
    } = Object.assign(bytes, {
      toString: (enc?: string): string =>
        enc === undefined || enc === "utf8" || enc === "utf-8"
          ? text
          : new TextDecoder().decode(bytes),
    });
    return withToString;
  };

  const statsFor = (normalized: string): Record<string, unknown> => {
    const text = store.get(normalized);
    const dir = text === undefined && isDir(normalized);
    return {
      isFile: (): boolean => text !== undefined,
      isDirectory: (): boolean => dir,
      isSymbolicLink: (): boolean => false,
      size: text === undefined ? 0 : new TextEncoder().encode(text).length,
      mtimeMs: 0,
      mtime: new Date(0),
    };
  };

  const statAt = (
    raw: unknown,
    options?: unknown,
  ): Record<string, unknown> | undefined => {
    const found = missingOrEscape(raw);
    const display = toDisplayPath(raw);
    if (found === null) {
      if (fieldOf(options, "throwIfNoEntry") === false) {
        return undefined;
      }
      throw enoentError(display);
    }
    if (found.normalized === "__compiler_probe__") {
      return statsFor("__compiler_probe__");
    }
    if (!store.has(found.normalized) && !isDir(found.normalized)) {
      if (fieldOf(options, "throwIfNoEntry") === false) {
        return undefined;
      }
      throw enoentError(display);
    }
    return statsFor(found.normalized);
  };

  const readdirAt = (raw: unknown, options?: unknown): unknown => {
    const slot = guard(raw);
    const display = toDisplayPath(raw);
    if (slot.escaped) {
      if (configContext) throw enoentError(display);
      throw escapeError(display);
    }
    const normalized = slot.normalized;
    if (normalized !== "" && !store.has(normalized) && !isDir(normalized)) {
      throw enoentError(display);
    }
    const children = new Map<string, { file: boolean; dir: boolean }>();
    const prefix = normalized === "" ? "" : `${normalized}/`;
    for (const key of store.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        children.set(rest, { file: true, dir: false });
      } else {
        const name = rest.slice(0, slash);
        const prev = children.get(name ?? "");
        children.set(name ?? "", {
          file: prev?.file ?? false,
          dir: true,
        });
      }
    }
    const names = [...children.keys()].sort();
    const withTypes = fieldOf(options, "withFileTypes") === true;
    if (!withTypes) return names;
    return names.map((name) => {
      const entry = children.get(name);
      return {
        name,
        path: normalized === "" ? "/" : `/${normalized}`,
        parentPath: normalized === "" ? "/" : `/${normalized}`,
        isFile: (): boolean => entry?.file === true,
        isDirectory: (): boolean => entry?.dir === true,
        isSymbolicLink: (): boolean => false,
      };
    });
  };

  return {
    existsAt,
    isDir,
    makeError,
    missingOrEscape,
    readAt,
    readdirAt,
    statAt,
    throwSandbox,
  };
}
