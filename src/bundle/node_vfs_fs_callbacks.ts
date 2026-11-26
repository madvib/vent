// packages/vent/src/bundle/node_vfs_fs_callbacks.ts — callback-style `node:fs` wrappers.

import { fieldOf } from "./node_vfs_paths.ts";
import { toDisplayPath } from "./node_vfs_fs_ctx.ts";
import type { FsReadOps } from "./node_vfs_fs_read.ts";
import type { FsWriteOps } from "./node_vfs_fs_write.ts";

export interface FsCallbacks {
  readonly invokeValue: (callback: unknown, work: () => unknown) => void;
  readonly invokeVoid: (callback: unknown, work: () => void) => void;
  readonly readFile: (path: unknown, opts: unknown, callback?: unknown) => void;
  readonly writeFile: (
    path: unknown,
    data: unknown,
    callback?: unknown,
  ) => void;
}

export function createFsCallbacks(
  read: FsReadOps,
  write: FsWriteOps,
): FsCallbacks {
  const { readAt, throwSandbox } = read;
  const { writeAt } = write;

  const callbackOf = (
    value: unknown,
  ): ((error: Error | null, value?: unknown) => void) | null => {
    if (typeof value !== "function") return null;
    const fn = value;
    return (error, result) => {
      fn(error, result);
    };
  };

  const callSync = (
    callback: unknown,
    work: () => unknown,
    withValue: boolean,
  ): void => {
    const done = callbackOf(callback);
    if (done === null) throw throwSandbox("__vent_missing_callback__");
    try {
      const value = work();
      if (withValue) {
        done(null, value);
      } else {
        done(null);
      }
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const readFile = (path: unknown, opts: unknown, callback?: unknown): void => {
    const done = callbackOf(callback ?? opts);
    const encoding: unknown =
      callback === undefined
        ? undefined
        : typeof opts === "string"
          ? opts
          : fieldOf(opts, "encoding");
    if (done === null) {
      throw throwSandbox(toDisplayPath(path));
    }
    callSync(done, () => readAt(path, encoding), true);
  };
  const writeFile = (path: unknown, data: unknown, callback?: unknown): void =>
    callSync(
      callbackOf(callback ?? data) ?? callback,
      () => {
        writeAt(path, data, false);
        return undefined;
      },
      false,
    );
  const invokeVoid = (callback: unknown, work: () => void): void =>
    callSync(
      callback,
      () => {
        work();
        return undefined;
      },
      false,
    );
  const invokeValue = (callback: unknown, work: () => unknown): void =>
    callSync(callback, work, true);

  return {
    invokeValue,
    invokeVoid,
    readFile,
    writeFile,
  };
}
