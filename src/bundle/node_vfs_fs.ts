// packages/vent/src/bundle/node_vfs_fs.ts — live workspace-sandboxed `node:fs`.

import { createFsCallbacks } from "./node_vfs_fs_callbacks.ts";
import { createFsReadOps } from "./node_vfs_fs_read.ts";
import { createFsWriteOps } from "./node_vfs_fs_write.ts";

export interface WorkspaceNodeFsOptions {
  readonly configContext?: boolean;
  // Path substrings the config sandbox answers empty: the call site names
  // what its toolchain looks up; the VFS itself names no compiler.
  readonly compilerProbePaths?: ReadonlyArray<string>;
  readonly onWrite?: (path: string, text: string) => void;
  readonly onRemove?: (path: string) => void;
  // Successful content reads report their normalized path: config
  // evaluation collects the read-set so the cache key covers exactly the
  // files the evaluated plugins observed.
  readonly onRead?: (path: string) => void;
}

export interface WorkspaceNodeFs {
  readonly readFileSync: (path: unknown, options?: unknown) => unknown;
  readonly writeFileSync: (path: unknown, data: unknown) => void;
  readonly appendFileSync: (path: unknown, data: unknown) => void;
  readonly existsSync: (path: unknown) => boolean;
  readonly statSync: (path: unknown, options?: unknown) => unknown;
  readonly lstatSync: (path: unknown, options?: unknown) => unknown;
  readonly readdirSync: (path: unknown, options?: unknown) => unknown;
  readonly mkdirSync: (path: unknown, options?: unknown) => void;
  readonly rmSync: (path: unknown, options?: unknown) => void;
  readonly unlinkSync: (path: unknown) => void;
  readonly copyFileSync: (source: unknown, dest: unknown) => void;
  readonly renameSync: (oldPath: unknown, newPath: unknown) => void;
  readonly realpathSync: ((path: unknown) => string) & {
    readonly native: (path: unknown) => string;
  };
  readonly accessSync: (path: unknown, mode?: unknown) => void;
  readonly constants: {
    readonly F_OK: number;
    readonly R_OK: number;
    readonly W_OK: number;
    readonly X_OK: number;
    readonly COPYFILE_EXCL: number;
  };
  readonly readFile: (
    path: unknown,
    options: unknown,
    callback?: unknown,
  ) => void;
  readonly writeFile: (
    path: unknown,
    data: unknown,
    callback?: unknown,
  ) => void;
  readonly stat: (path: unknown, callback: unknown) => void;
  readonly lstat: (path: unknown, callback: unknown) => void;
  readonly readdir: (path: unknown, callback: unknown) => void;
  readonly mkdir: (path: unknown, callback: unknown) => void;
  readonly rm: (path: unknown, callback: unknown) => void;
  readonly unlink: (path: unknown, callback: unknown) => void;
  readonly realpath: (path: unknown, callback: unknown) => void;
  readonly access: (path: unknown, callback: unknown) => void;
  readonly promises: {
    readonly readFile: (path: unknown, options?: unknown) => Promise<unknown>;
    readonly writeFile: (path: unknown, data: unknown) => Promise<void>;
    readonly appendFile: (path: unknown, data: unknown) => Promise<void>;
    readonly stat: (path: unknown) => Promise<unknown>;
    readonly lstat: (path: unknown) => Promise<unknown>;
    readonly readdir: (path: unknown, options?: unknown) => Promise<unknown>;
    readonly mkdir: (path: unknown, options?: unknown) => Promise<void>;
    readonly rm: (path: unknown, options?: unknown) => Promise<void>;
    readonly unlink: (path: unknown) => Promise<void>;
    readonly realpath: (path: unknown) => Promise<string>;
    readonly access: (path: unknown, mode?: unknown) => Promise<void>;
    readonly copyFile: (source: unknown, dest: unknown) => Promise<void>;
    readonly rename: (oldPath: unknown, newPath: unknown) => Promise<void>;
  };
}

export function createWorkspaceNodeFs(
  initialFiles: Readonly<Record<string, string>>,
  options: WorkspaceNodeFsOptions = {},
): WorkspaceNodeFs {
  const store = new Map<string, string>();
  for (const [path, text] of Object.entries(initialFiles)) {
    store.set(path, text);
  }
  const configContext = options.configContext === true;
  const compilerProbes: ReadonlyArray<string> =
    options.compilerProbePaths ?? [];

  const ctx = { store, configContext, compilerProbes, options };
  const readOps = createFsReadOps(ctx);
  const { readAt, readdirAt, statAt } = readOps;
  const writeOps = createFsWriteOps(ctx, readOps);
  const {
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
  } = writeOps;
  const callbacks = createFsCallbacks(readOps, writeOps);
  const { invokeValue, invokeVoid, readFile, writeFile } = callbacks;

  const fs: WorkspaceNodeFs = {
    readFileSync,
    writeFileSync,
    appendFileSync,
    existsSync,
    statSync,
    lstatSync,
    readdirSync,
    mkdirSync,
    rmSync,
    unlinkSync,
    copyFileSync,
    renameSync,
    realpathSync,
    accessSync,
    constants: {
      F_OK: 0,
      R_OK: 4,
      W_OK: 2,
      X_OK: 1,
      COPYFILE_EXCL: 1,
    },
    readFile,
    writeFile,
    stat: (path, callback) => invokeValue(callback, () => statAt(path)),
    lstat: (path, callback) => invokeValue(callback, () => statAt(path)),
    readdir: (path, callback) => invokeValue(callback, () => readdirAt(path)),
    mkdir: (path, callback) => invokeVoid(callback, () => mkdirSync(path)),
    rm: (path, callback) => invokeVoid(callback, () => rmSync(path)),
    unlink: (path, callback) => invokeVoid(callback, () => unlinkSync(path)),
    realpath: (path, callback) =>
      invokeValue(callback, () => realpathCheck(path)),
    access: (path, callback) => invokeVoid(callback, () => accessSync(path)),
    promises: {
      readFile: (path, opts) =>
        Promise.resolve().then(() => readAt(path, opts)),
      writeFile: (path, data) =>
        Promise.resolve().then(() => {
          writeAt(path, data, false);
        }),
      appendFile: (path, data) =>
        Promise.resolve().then(() => {
          writeAt(path, data, true);
        }),
      stat: (path) => Promise.resolve().then(() => statAt(path)),
      lstat: (path) => Promise.resolve().then(() => statAt(path)),
      readdir: (path, opts) =>
        Promise.resolve().then(() => readdirAt(path, opts)),
      mkdir: (path, opts) =>
        Promise.resolve().then(() => {
          mkdirSync(path, opts);
        }),
      rm: (path, opts) =>
        Promise.resolve().then(() => {
          rmSync(path, opts);
        }),
      unlink: (path) =>
        Promise.resolve().then(() => {
          unlinkSync(path);
        }),
      realpath: (path) => Promise.resolve().then(() => realpathCheck(path)),
      access: (path, mode) =>
        Promise.resolve().then(() => {
          accessSync(path, mode);
        }),
      copyFile: (source, dest) =>
        Promise.resolve().then(() => {
          copyFileSync(source, dest);
        }),
      rename: (oldPath, newPath) =>
        Promise.resolve().then(() => {
          renameSync(oldPath, newPath);
        }),
    },
  };
  return fs;
}
