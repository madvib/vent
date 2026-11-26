// packages/vent/src/bundle/node_vfs_render_tail.ts — static tail of the virtual `node:fs` browser module.

export const VENT_FS_MODULE_TAIL = `const __write = (raw, data, append) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (found.relative === "__compiler_probe__") return;
  const text = typeof data === "string" ? data : (data instanceof Uint8Array ? new TextDecoder().decode(data) : String(data));
  const next = append ? (__files.get(found.relative) ?? "") + text : text;
  __files.set(found.relative, next);
  if (typeof globalThis.__vent?.workspaceWrite === "function") {
    const path = found.relative;
    void globalThis.__vent.workspaceWrite({ path, text: next });
  }
};
const __remove = (raw, recursive) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (found.relative === "") {
    if (recursive) {
      __files.clear();
      return;
    }
    throw __configContext ? __enoent(display) : __escape(display);
  }
  if (__files.has(found.relative)) {
    __files.delete(found.relative);
    return;
  }
  if (__isDir(found.relative)) {
    if (!recursive) throw __enoent(display);
    const prefix = found.relative + "/";
    for (const key of [...__files.keys()]) {
      if (key.startsWith(prefix)) __files.delete(key);
    }
    return;
  }
  throw __enoent(display);
};
const __realpath = (raw) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (found.relative === "__compiler_probe__") return "/__compiler_probe__";
  if (!__files.has(found.relative) && !__isDir(found.relative)) throw __enoent(display);
  return "/" + found.relative;
};
export const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, COPYFILE_EXCL: 1 };
export const readFileSync = (path, encoding) => __read(path, encoding);
export const writeFileSync = (path, data) => __write(path, data, false);
export const appendFileSync = (path, data) => __write(path, data, true);
export const existsSync = (raw) => {
  const slot = __normalize(raw);
  if (slot.escaped) return false;
  if (slot.relative === "") return true;
  if (__files.has(slot.relative)) return true;
  return __isDir(slot.relative);
};
export const statSync = (path, options) => __stat(path, options);
export const lstatSync = (path, options) => __stat(path, options);
export const readdirSync = (path, options) => __readdir(path, options);
export const mkdirSync = (raw, options) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (found.relative !== "" && !__files.has(found.relative)) {
    if (!(options && options.recursive === true) && !__isDir(found.relative)) {
      __files.set(found.relative + "/.keep", "");
    }
  }
};
export const rmSync = (path, options) => {
  const recursive = Boolean(options && (options.recursive === true || options.force === true));
  __remove(path, recursive);
};
export const unlinkSync = (raw) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (!__files.has(found.relative)) throw __enoent(display);
  __files.delete(found.relative);
};
export const copyFileSync = (src, dest) => __write(dest, __read(src, "utf8"), false);
export const renameSync = (oldPath, newPath) => {
  const oldFound = __miss(oldPath);
  const newFound = __miss(newPath);
  if (oldFound === null) throw __enoent(__display(oldPath));
  if (newFound === null) throw __enoent(__display(newPath));
  const text = __files.get(oldFound.relative);
  if (text === undefined) throw __enoent(__display(oldPath));
  __files.delete(oldFound.relative);
  __files.set(newFound.relative, text);
};
export const realpathSync = Object.assign((path) => __realpath(path), { native: (path) => __realpath(path) });
export const accessSync = (raw) => {
  const found = __miss(raw);
  const display = __display(raw);
  if (found === null) throw __enoent(display);
  if (found.relative !== "" && !__files.has(found.relative) && !__isDir(found.relative)) throw __enoent(display);
};
const __cb = (work, callback, withValue) => {
  try {
    const value = work();
    if (withValue) callback(null, value);
    else callback(null);
  } catch (error) {
    callback(error instanceof Error ? error : new Error(String(error)));
  }
};
export const readFile = (path, opts, callback) => {
  const done = typeof callback === "function" ? callback : opts;
  const encoding = callback === undefined ? undefined : (typeof opts === "string" ? opts : opts && opts.encoding);
  __cb(() => __read(path, encoding), done, true);
};
export const writeFile = (path, data, callback) => __cb(() => __write(path, data, false), callback ?? data, false);
export const stat = (path, callback) => __cb(() => __stat(path), callback, true);
export const lstat = (path, callback) => __cb(() => __stat(path), callback, true);
export const readdir = (path, callback) => __cb(() => __readdir(path), callback, true);
export const mkdir = (path, callback) => __cb(() => mkdirSync(path), callback, false);
export const rm = (path, callback) => __cb(() => __remove(path, false), callback, false);
export const unlink = (path, callback) => __cb(() => unlinkSync(path), callback, false);
export const realpath = (path, callback) => __cb(() => __realpath(path), callback, true);
export const access = (path, callback) => __cb(() => accessSync(path), callback, false);
export const promises = {
  readFile: (path, opts) => Promise.resolve().then(() => __read(path, opts)),
  writeFile: (path, data) => Promise.resolve().then(() => __write(path, data, false)),
  appendFile: (path, data) => Promise.resolve().then(() => __write(path, data, true)),
  stat: (path) => Promise.resolve().then(() => __stat(path)),
  lstat: (path) => Promise.resolve().then(() => __stat(path)),
  readdir: (path, opts) => Promise.resolve().then(() => __readdir(path, opts)),
  mkdir: (path, opts) => Promise.resolve().then(() => mkdirSync(path, opts)),
  rm: (path, opts) => Promise.resolve().then(() => rmSync(path, opts)),
  unlink: (path) => Promise.resolve().then(() => unlinkSync(path)),
  realpath: (path) => Promise.resolve().then(() => __realpath(path)),
  access: (path) => Promise.resolve().then(() => accessSync(path)),
  copyFile: (src, dest) => Promise.resolve().then(() => copyFileSync(src, dest)),
  rename: (oldPath, newPath) => Promise.resolve().then(() => renameSync(oldPath, newPath)),
};
export default { readFileSync, existsSync, statSync, promises, constants };
`;
