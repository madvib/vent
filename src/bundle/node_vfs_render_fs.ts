// packages/vent/src/bundle/node_vfs_render_fs.ts — virtual `node:fs` browser module template.

import { VENT_FS_MODULE_TAIL } from "./node_vfs_render_tail.ts";

export function renderVirtualNodeFsModule(
  initialFiles: Readonly<Record<string, string>>,
  options: {
    readonly configContext?: boolean;
    readonly compilerProbePaths?: ReadonlyArray<string>;
  } = {},
): string {
  const filesJson = JSON.stringify(initialFiles);
  const configJson = JSON.stringify(options.configContext === true);
  const probesJson = JSON.stringify(options.compilerProbePaths ?? []);
  return (
    `const __files = new Map(Object.entries(${filesJson}));
// The live file map, published for the client: plugin closures created by
// config evaluation keep reading through THIS map during app builds, so
// the client syncs it with current workspace bytes before every build.
// Without the sync, transform-time reads serve eval-time bytes forever.
globalThis.__ventLastSnapshot = __files;
const __configContext = ${configJson};
const __probes = ${probesJson};
const __roots = ["/etc/", "/proc/", "/sys/", "/dev/", "/var/", "/usr/", "/bin/", "/sbin/", "/home/", "/root/", "/tmp/"];
const __drive = /^[a-zA-Z]:[\\\\/]/;
const __escape = (raw) => {
  const error = new Error("EACCES: permission denied, path escapes workspace sandbox: " + raw);
  error.code = "EACCES";
  return error;
};
const __enoent = (raw) => {
  const error = new Error("ENOENT: no such file or directory, " + raw);
  error.code = "ENOENT";
  return error;
};
const __normalize = (raw) => {
  let text = typeof raw === "string" ? raw : String(raw && raw.href !== undefined ? raw.href : raw);
  if (text.startsWith("file://")) {
    try { text = decodeURIComponent(new URL(text).pathname); }
    catch { text = text.slice("file://".length); }
  }
  const drive = __drive.test(text);
  const absolute = text.startsWith("/");
  const out = [];
  for (const part of text.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return { relative: "", escaped: true };
      out.pop();
      continue;
    }
    out.push(part);
  }
  const relative = out.join("/");
  if (relative === "appdata" || relative.startsWith("appdata/")) return { relative, escaped: true };
  if (absolute) {
    if (drive) return { relative, escaped: true };
    for (const root of __roots) {
      if (text === root.slice(0, -1) || text.startsWith(root)) return { relative, escaped: true };
    }
  } else if (drive) {
    return { relative, escaped: true };
  }
  return { relative, escaped: false };
};
const __miss = (raw) => {
  const slot = __normalize(raw);
  if (slot.escaped) return null;
  if (typeof raw === "string" && __configContext && __probes.some((probe) => raw.includes(probe))) return { relative: "__compiler_probe__" };
  return slot;
};
const __isDir = (relative) => {
  if (relative === "") return true;
  const prefix = relative + "/";
  for (const key of __files.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
};
const __read = (raw, encoding) => {
  const found = __miss(raw);
  const display = typeof raw === "string" ? raw : String(raw);
  if (found === null) throw __enoent(display);
  if (found.relative === "__compiler_probe__") return "";
  const text = __files.get(found.relative);
  if (text === undefined) throw __enoent(display);
  if (typeof globalThis.__ventConfigReadSet?.add === "function") globalThis.__ventConfigReadSet.add(found.relative);
  const enc = typeof encoding === "string" ? encoding : encoding && encoding.encoding;
  if (enc === "utf8" || enc === "utf-8") return text;
  const bytes = new TextEncoder().encode(text);
  bytes.toString = (e) => (e === undefined || e === "utf8" || e === "utf-8" ? text : new TextDecoder().decode(bytes));
  return bytes;
};
const __stats = (relative) => {
  const text = __files.get(relative);
  const dir = text === undefined && __isDir(relative);
  return {
    isFile: () => text !== undefined,
    isDirectory: () => dir,
    isSymbolicLink: () => false,
    size: text === undefined ? 0 : new TextEncoder().encode(text).length,
    mtimeMs: 0,
    mtime: new Date(0),
  };
};
const __stat = (raw, options) => {
  const found = __miss(raw);
  const display = typeof raw === "string" ? raw : String(raw);
  if (found === null) {
    if (options && options.throwIfNoEntry === false) return undefined;
    throw __enoent(display);
  }
  if (found.relative === "__compiler_probe__") return __stats("__compiler_probe__");
  if (!__files.has(found.relative) && !__isDir(found.relative)) {
    if (options && options.throwIfNoEntry === false) return undefined;
    throw __enoent(display);
  }
  return __stats(found.relative);
};
const __readdir = (raw, options) => {
  const slot = __normalize(raw);
  const display = typeof raw === "string" ? raw : String(raw);
  if (slot.escaped) {
    if (__configContext) throw __enoent(display);
    throw __escape(display);
  }
  const relative = slot.relative;
  if (relative !== "" && !__files.has(relative) && !__isDir(relative)) throw __enoent(display);
  const children = new Map();
  const prefix = relative === "" ? "" : relative + "/";
  for (const key of __files.keys()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) children.set(rest, { file: true, dir: false });
    else {
      const name = rest.slice(0, slash);
      const prev = children.get(name);
      children.set(name, { file: prev ? prev.file : false, dir: true });
    }
  }
  const names = [...children.keys()].sort();
  if (!(options && options.withFileTypes === true)) return names;
  const dirPath = relative === "" ? "/" : "/" + relative;
  return names.map((name) => {
    const entry = children.get(name);
    return {
      name,
      path: dirPath,
      parentPath: dirPath,
      isFile: () => entry.file === true,
      isDirectory: () => entry.dir === true,
      isSymbolicLink: () => false,
    };
  });
};
const __display = (raw) => (typeof raw === "string" ? raw : String(raw));
` + VENT_FS_MODULE_TAIL
  );
}
