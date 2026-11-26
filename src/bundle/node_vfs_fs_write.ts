// packages/vent/src/bundle/node_vfs_fs_write.ts — write-side `node:fs` sandbox operations.

import { decodeWriteData, enoentError, fieldOf } from "./node_vfs_paths.ts";
import { toDisplayPath, type WorkspaceFsCtx } from "./node_vfs_fs_ctx.ts";
import type { FsReadOps } from "./node_vfs_fs_read.ts";

export interface FsWriteOps {
  readonly accessSync: (path: unknown, mode?: unknown) => void;
  readonly appendFileSync: (path: unknown, data: unknown) => void;
  readonly copyFileSync: (source: unknown, dest: unknown) => void;
  readonly existsSync: (path: unknown) => boolean;
  readonly lstatSync: (path: unknown, opts?: unknown) => unknown;
  readonly mkdirSync: (path: unknown, opts?: unknown) => void;
  readonly readFileSync: (path: unknown, encoding?: unknown) => unknown;
  readonly readdirSync: (path: unknown, opts?: unknown) => unknown;
  readonly realpathCheck: (path: unknown) => string;
  readonly realpathSync: ((path: unknown) => string) & {
    readonly native: (path: unknown) => string;
  };
  readonly renameSync: (oldPath: unknown, newPath: unknown) => void;
  readonly rmSync: (path: unknown, opts?: unknown) => void;
  readonly statSync: (path: unknown, opts?: unknown) => unknown;
  readonly unlinkSync: (path: unknown) => void;
  readonly writeAt: (raw: unknown, data: unknown, append: boolean) => void;
  readonly writeFileSync: (path: unknown, data: unknown) => void;
}

export function createFsWriteOps(
  ctx: WorkspaceFsCtx,
  read: FsReadOps,
): FsWriteOps {
  const { configContext, options, store } = ctx;
  const {
    existsAt,
    isDir,
    makeError,
    missingOrEscape,
    readAt,
    readdirAt,
    statAt,
  } = read;

  const writeAt = (raw: unknown, data: unknown, append: boolean): void => {
    const found = missingOrEscape(raw);
    const display = toDisplayPath(raw);
    if (found === null) throw enoentError(display);
    if (found.normalized === "__compiler_probe__") return;
    const text = decodeWriteData(data);
    const prev = append ? (store.get(found.normalized) ?? "") : "";
    const next = append ? `${prev}${text}` : text;
    store.set(found.normalized, next);
    options.onWrite?.(found.normalized, next);
  };

  const removeAt = (raw: unknown, recursive: boolean): void => {
    const found = missingOrEscape(raw);
    const display = toDisplayPath(raw);
    if (found === null) throw enoentError(display);
    if (found.normalized === "") {
      if (recursive) {
        for (const key of store.keys()) {
          store.delete(key);
          options.onRemove?.(key);
        }
        return;
      }
      throw makeError(configContext ? "ENOENT" : "EACCES", display);
    }
    if (store.has(found.normalized)) {
      store.delete(found.normalized);
      options.onRemove?.(found.normalized);
      return;
    }
    if (isDir(found.normalized)) {
      if (!recursive) throw enoentError(display);
      const prefix = `${found.normalized}/`;
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) {
          store.delete(key);
          options.onRemove?.(key);
        }
      }
      return;
    }
    throw enoentError(display);
  };

  const readFileSync = (path: unknown, encoding?: unknown): unknown =>
    readAt(path, encoding);
  const writeFileSync = (path: unknown, data: unknown): void =>
    writeAt(path, data, false);
  const appendFileSync = (path: unknown, data: unknown): void =>
    writeAt(path, data, true);
  const existsSync = (path: unknown): boolean => existsAt(path);
  const statSync = (path: unknown, opts?: unknown): unknown =>
    statAt(path, opts);
  const lstatSync = (path: unknown, opts?: unknown): unknown =>
    statAt(path, opts);
  const readdirSync = (path: unknown, opts?: unknown): unknown =>
    readdirAt(path, opts);
  const mkdirSync = (path: unknown, opts?: unknown): void => {
    const found = missingOrEscape(path);
    const display = toDisplayPath(path);
    if (found === null) throw enoentError(display);
    if (found.normalized !== "" && !store.has(found.normalized)) {
      const recursive = fieldOf(opts, "recursive") === true;
      if (!recursive && !isDir(found.normalized)) {
        store.set(`${found.normalized}/.keep`, "");
      }
    }
  };
  const rmSync = (path: unknown, opts?: unknown): void => {
    const recursive =
      fieldOf(opts, "recursive") === true || fieldOf(opts, "force") === true;
    removeAt(path, recursive);
  };
  const unlinkSync = (path: unknown): void => {
    const found = missingOrEscape(path);
    const display = toDisplayPath(path);
    if (found === null) throw enoentError(display);
    if (!store.has(found.normalized)) throw enoentError(display);
    store.delete(found.normalized);
    options.onRemove?.(found.normalized);
  };
  const copyFileSync = (source: unknown, dest: unknown): void => {
    const text = readAt(source, "utf8");
    writeAt(dest, text, false);
  };
  const renameSync = (oldPath: unknown, newPath: unknown): void => {
    const oldFound = missingOrEscape(oldPath);
    const newFound = missingOrEscape(newPath);
    if (oldFound === null) throw enoentError(toDisplayPath(oldPath));
    if (newFound === null) throw enoentError(toDisplayPath(newPath));
    const text = store.get(oldFound.normalized);
    if (text === undefined) throw enoentError(toDisplayPath(oldPath));
    store.delete(oldFound.normalized);
    store.set(newFound.normalized, text);
    options.onRemove?.(oldFound.normalized);
    options.onWrite?.(newFound.normalized, text);
  };
  const realpathCheck = (path: unknown): string => {
    const found = missingOrEscape(path);
    const display = toDisplayPath(path);
    if (found === null) throw enoentError(display);
    if (found.normalized === "__compiler_probe__") return "/__compiler_probe__";
    if (!store.has(found.normalized) && !isDir(found.normalized)) {
      throw enoentError(display);
    }
    return `/${found.normalized}`;
  };
  interface RealpathSync {
    (path: unknown): string;
    readonly native: (path: unknown) => string;
  }
  const realpathSync: RealpathSync = Object.assign(realpathCheck, {
    native: realpathCheck,
  });
  const accessSync = (path: unknown, _mode?: unknown): void => {
    const found = missingOrEscape(path);
    const display = toDisplayPath(path);
    if (found === null) throw enoentError(display);
    if (
      found.normalized !== "" &&
      !store.has(found.normalized) &&
      !isDir(found.normalized)
    ) {
      throw enoentError(display);
    }
  };

  return {
    accessSync,
    appendFileSync,
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathCheck,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeAt,
    writeFileSync,
  };
}
