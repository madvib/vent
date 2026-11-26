// packages/vent/tests/node_vfs.test.ts — the workspace-sandboxed `node:fs`.
//
// Given the workspace file map, When `createWorkspaceNodeFs` reads, writes,
// lists, stats, and removes through sync, callback, and promises surfaces,
// Then every operation stays inside `/` (escapes throw `EACCES`, config
// context answers `ENOENT`/`false`), and `resolveVirtualNodeFs` maps every
// `node:fs` spelling to the virtual module ids the bundler serves.
import { test } from "bun:test";
import {
  VIRTUAL_NODE_FS_ID,
  VIRTUAL_NODE_FS_PROMISES_ID,
  createWorkspaceNodeFs,
  renderVirtualNodeFsModule,
  renderVirtualNodeFsPromisesModule,
  resolveVirtualNodeFs,
} from "../src/bundle/node_vfs.ts";

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${what} to be ${String(expected)}, got ${String(actual)}`,
    );
  }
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

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== "object" && typeof error !== "function")
    return undefined;
  if (error === null) return undefined;
  const code: unknown = fieldOf(error, "code");
  return typeof code === "string" ? code : undefined;
}

function isCallable(
  value: unknown,
): value is (...args: Array<unknown>) => unknown {
  return typeof value === "function";
}

function statsOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new Error("expected stats object");
  }
  const record: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) record[key] = entry;
  return record;
}

interface DecodedBytes extends Uint8Array {
  toString(encoding?: string): string;
}

function isDecodedBytes(value: unknown): value is DecodedBytes {
  return (
    value instanceof Uint8Array &&
    typeof value.toString === "function" &&
    value.toString.length > 0
  );
}

function codeOf(work: () => unknown): string | undefined {
  try {
    work();
  } catch (error) {
    return errorCodeOf(error);
  }
  return undefined;
}

const FILES = {
  "package.json": JSON.stringify({ dependencies: {} }),
  "src/main.ts": 'const root = document.getElementById("app");\n',
  "data/config.json": JSON.stringify({ theme: "dark" }),
};

test("resolveVirtualNodeFs maps every node:fs spelling to virtual ids", () => {
  equal(resolveVirtualNodeFs("node:fs"), VIRTUAL_NODE_FS_ID, "node:fs");
  equal(resolveVirtualNodeFs("fs"), VIRTUAL_NODE_FS_ID, "bare fs");
  equal(resolveVirtualNodeFs("/node/fs.mjs"), VIRTUAL_NODE_FS_ID, "esm.sh fs");
  equal(
    resolveVirtualNodeFs("https://esm.sh/node/fs.mjs"),
    VIRTUAL_NODE_FS_ID,
    "absolute esm.sh fs",
  );
  equal(
    resolveVirtualNodeFs("node:fs/promises"),
    VIRTUAL_NODE_FS_PROMISES_ID,
    "node:fs/promises",
  );
  equal(
    resolveVirtualNodeFs("fs/promises"),
    VIRTUAL_NODE_FS_PROMISES_ID,
    "bare fs/promises",
  );
  equal(
    resolveVirtualNodeFs("/node/fs/promises.mjs"),
    VIRTUAL_NODE_FS_PROMISES_ID,
    "esm.sh promises",
  );
  equal(resolveVirtualNodeFs("node:path"), null, "node:path passthrough");
  equal(resolveVirtualNodeFs("node:fs/streams"), null, "deep fs passthrough");
  equal(
    resolveVirtualNodeFs(VIRTUAL_NODE_FS_ID),
    VIRTUAL_NODE_FS_ID,
    "already-resolved virtual fs id",
  );
  equal(
    resolveVirtualNodeFs(VIRTUAL_NODE_FS_PROMISES_ID),
    VIRTUAL_NODE_FS_PROMISES_ID,
    "already-resolved virtual fs/promises id",
  );
});

test("readFileSync returns text for utf8 and bytes with toString otherwise", () => {
  const fs = createWorkspaceNodeFs(FILES);
  equal(
    fs.readFileSync("data/config.json", "utf8"),
    JSON.stringify({ theme: "dark" }),
    "utf8 read",
  );
  const rawBytes: unknown = fs.readFileSync("data/config.json");
  if (!isDecodedBytes(rawBytes)) throw new Error("expected decodable bytes");
  const bytes = rawBytes;
  equal(
    bytes.toString("utf8"),
    JSON.stringify({ theme: "dark" }),
    "bytes toString",
  );
  equal(
    codeOf(() => fs.readFileSync("data/missing.json")),
    "ENOENT",
    "missing",
  );
});

test("writeFileSync and appendFileSync persist and notify", () => {
  const writes: Array<string> = [];
  const fs = createWorkspaceNodeFs(FILES, {
    onWrite: (path) => writes.push(path),
  });
  fs.writeFileSync("data/new.txt", "hello");
  equal(fs.readFileSync("data/new.txt", "utf8"), "hello", "written text");
  fs.appendFileSync("data/new.txt", " world");
  equal(fs.readFileSync("data/new.txt", "utf8"), "hello world", "appended");
  equal(writes.join(","), "data/new.txt,data/new.txt", "write callbacks");
});

test("file:// and URL paths unwrap to the workspace", () => {
  const fs = createWorkspaceNodeFs(FILES);
  equal(
    fs.readFileSync("file:///data/config.json", "utf8"),
    JSON.stringify({ theme: "dark" }),
    "file:// read",
  );
  equal(
    fs.readFileSync(new URL("file:///src/main.ts"), "utf8"),
    FILES["src/main.ts"],
    "URL read",
  );
});

test("existsSync answers files, directory prefixes, and the root", () => {
  const fs = createWorkspaceNodeFs(FILES);
  equal(fs.existsSync(""), true, "root");
  equal(fs.existsSync("/"), true, "slash root");
  equal(fs.existsSync("data/config.json"), true, "file");
  equal(fs.existsSync("src"), true, "directory prefix");
  equal(fs.existsSync("nope"), false, "missing");
  equal(fs.existsSync("../outside"), false, "escape reads false");
  equal(fs.existsSync("appdata/key"), false, "appdata reads false");
});

test("readdirSync lists sorted children and Dirent objects", () => {
  const fs = createWorkspaceNodeFs(FILES);
  const rootEntries: unknown = fs.readdirSync("/");
  if (!Array.isArray(rootEntries)) throw new Error("expected root entries");
  const root: Array<string> = [];
  for (const entry of rootEntries) {
    if (typeof entry !== "string") throw new Error("expected string entry");
    root.push(entry);
  }
  equal(
    JSON.stringify(root),
    JSON.stringify(["data", "package.json", "src"]),
    "root",
  );
  const direntEntries: unknown = fs.readdirSync("data", {
    withFileTypes: true,
  });
  if (!Array.isArray(direntEntries)) throw new Error("expected dirents");
  const data: Array<{
    readonly name: string;
    readonly path: string;
    readonly parentPath: string;
    readonly isFile: () => boolean;
    readonly isDirectory: () => boolean;
  }> = [];
  for (const entry of direntEntries) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("expected dirent object");
    }
    const record: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) record[key] = value;
    const direntIsFile: unknown = record["isFile"];
    const direntIsDirectory: unknown = record["isDirectory"];
    const direntName: unknown = record["name"];
    const direntPath: unknown = record["path"];
    const direntParentPath: unknown = record["parentPath"];
    if (
      typeof direntName !== "string" ||
      typeof direntPath !== "string" ||
      typeof direntParentPath !== "string" ||
      !isCallable(direntIsFile) ||
      !isCallable(direntIsDirectory)
    ) {
      throw new Error("expected dirent shape");
    }
    data.push({
      name: direntName,
      path: direntPath,
      parentPath: direntParentPath,
      isFile: () => direntIsFile() === true,
      isDirectory: () => direntIsDirectory() === true,
    });
  }
  equal(data.length, 1, "one child");
  equal(data[0]?.name, "config.json", "child name");
  equal(data[0]?.path, "/data", "dir path");
  equal(data[0]?.isFile(), true, "isFile");
  equal(
    codeOf(() => fs.readdirSync("nope")),
    "ENOENT",
    "missing dir",
  );
});

test("statSync and lstatSync report files, dirs, and throwIfNoEntry", () => {
  const fs = createWorkspaceNodeFs(FILES);
  const fileRecord = statsOf(fs.statSync("data/config.json"));
  const fileIsFile: unknown = fileRecord["isFile"];
  const fileIsDirectory: unknown = fileRecord["isDirectory"];
  const fileIsSymbolicLink: unknown = fileRecord["isSymbolicLink"];
  const fileSize: unknown = fileRecord["size"];
  if (
    !isCallable(fileIsFile) ||
    !isCallable(fileIsDirectory) ||
    !isCallable(fileIsSymbolicLink) ||
    typeof fileSize !== "number"
  ) {
    throw new Error("expected file stats shape");
  }
  equal(fileIsFile(), true, "file");
  equal(fileIsDirectory(), false, "not dir");
  equal(fileIsSymbolicLink(), false, "no symlink");
  const dirRecord = statsOf(fs.statSync("data"));
  const dirIsDirectory: unknown = dirRecord["isDirectory"];
  if (!isCallable(dirIsDirectory)) throw new Error("expected dir isDirectory");
  equal(dirIsDirectory(), true, "dir");
  equal(
    fs.statSync("nope", { throwIfNoEntry: false }),
    undefined,
    "throwIfNoEntry false",
  );
  equal(
    codeOf(() => fs.statSync("nope")),
    "ENOENT",
    "stat missing",
  );
  const lstatRecord = statsOf(fs.lstatSync("data/config.json"));
  const lstatIsFile: unknown = lstatRecord["isFile"];
  if (!isCallable(lstatIsFile)) throw new Error("expected lstat isFile");
  equal(lstatIsFile(), true, "lstat file");
});

test("mkdirSync, rmSync, unlinkSync, copyFileSync, renameSync mutate the map", () => {
  const removed: Array<string> = [];
  const fs = createWorkspaceNodeFs(FILES, {
    onRemove: (path) => removed.push(path),
  });
  fs.mkdirSync("logs");
  equal(fs.existsSync("logs"), true, "mkdir");
  fs.writeFileSync("logs/a.txt", "a");
  fs.copyFileSync("logs/a.txt", "logs/b.txt");
  equal(fs.readFileSync("logs/b.txt", "utf8"), "a", "copied");
  fs.renameSync("logs/b.txt", "logs/c.txt");
  equal(fs.existsSync("logs/b.txt"), false, "rename removes source");
  equal(fs.readFileSync("logs/c.txt", "utf8"), "a", "rename target");
  fs.unlinkSync("logs/c.txt");
  equal(fs.existsSync("logs/c.txt"), false, "unlink");
  fs.rmSync("logs", { recursive: true });
  equal(fs.existsSync("logs"), false, "recursive rm");
  equal(removed.includes("logs/c.txt"), true, "remove callback");
});

test("escapes throw EACCES on reads, writes, and metadata", () => {
  const fs = createWorkspaceNodeFs(FILES);
  for (const escape of ["../outside", "/etc/passwd", "appdata/secrets.json"]) {
    equal(
      codeOf(() => fs.readFileSync(escape)),
      "EACCES",
      `read ${escape}`,
    );
    equal(
      codeOf(() => fs.writeFileSync(escape, "x")),
      "EACCES",
      `write ${escape}`,
    );
    equal(
      codeOf(() => fs.statSync(escape)),
      "EACCES",
      `stat ${escape}`,
    );
    equal(
      codeOf(() => fs.realpathSync(escape)),
      "EACCES",
      `realpath ${escape}`,
    );
  }
});

test("configContext answers ENOENT and false on parent-directory probes", () => {
  const fs = createWorkspaceNodeFs(FILES, {
    configContext: true,
    compilerProbePaths: ["solid-refresh"],
  });
  equal(
    codeOf(() => fs.readFileSync("../package.json")),
    "ENOENT",
    "config read escape",
  );
  equal(fs.existsSync("../package.json"), false, "config exists escape");
  equal(
    fs.readFileSync("x/@solid-refresh", "utf8"),
    "",
    "compiler probe empty",
  );
  equal(
    fs.readFileSync("data/config.json", "utf8"),
    JSON.stringify({ theme: "dark" }),
    "config reads workspace",
  );
});

test("promises surface mirrors sync reads, writes, and escapes", async () => {
  const fs = createWorkspaceNodeFs(FILES);
  equal(
    await fs.promises.readFile("data/config.json", "utf8"),
    JSON.stringify({ theme: "dark" }),
    "promises read",
  );
  await fs.promises.writeFile("notes.txt", "hi");
  equal(
    await fs.promises.readFile("notes.txt", "utf8"),
    "hi",
    "promises write",
  );
  await fs.promises.appendFile("notes.txt", "!");
  const statResult: unknown = await fs.promises.stat("notes.txt");
  const statRecord = statsOf(statResult);
  const statIsFile: unknown = statRecord["isFile"];
  if (!isCallable(statIsFile)) throw new Error("expected isFile");
  equal(statIsFile(), true, "promises stat");
  let code: string | undefined;
  try {
    await fs.promises.readFile("../outside");
  } catch (error) {
    code = errorCodeOf(error);
  }
  equal(code, "EACCES", "promises escape");
});

test("callback surface reports values and errors without throwing", async () => {
  const fs = createWorkspaceNodeFs(FILES);
  const read = await new Promise<string>((resolve, reject) => {
    fs.readFile(
      "data/config.json",
      "utf8",
      (error: unknown, value: unknown) => {
        if (error !== null && error !== undefined) reject(error);
        else if (typeof value !== "string") reject(new Error("expected text"));
        else resolve(value);
      },
    );
  });
  equal(read, JSON.stringify({ theme: "dark" }), "callback read");
  const failure = await new Promise<string | undefined>((resolve) => {
    fs.readFile("../outside", (error: unknown) => {
      resolve(errorCodeOf(error));
    });
  });
  equal(failure, "EACCES", "callback escape");
});

test("constants and realpathSync.native cover the compiler surface", () => {
  const fs = createWorkspaceNodeFs(FILES);
  equal(fs.constants.F_OK, 0, "F_OK");
  equal(fs.constants.R_OK, 4, "R_OK");
  equal(fs.constants.W_OK, 2, "W_OK");
  equal(fs.constants.X_OK, 1, "X_OK");
  equal(fs.realpathSync("data/config.json"), "/data/config.json", "realpath");
  equal(
    fs.realpathSync.native("data/config.json"),
    "/data/config.json",
    "realpath native",
  );
  fs.accessSync("data/config.json");
  equal(
    codeOf(() => fs.accessSync("nope")),
    "ENOENT",
    "access missing",
  );
  equal(
    codeOf(() => fs.copyFileSync("nope", "dest")),
    "ENOENT",
    "copy missing",
  );
});

test("rendered virtual modules serve the sandbox and the promises re-export", () => {
  const code = renderVirtualNodeFsModule(FILES, { configContext: false });
  for (const token of [
    "readFileSync",
    "writeFileSync",
    "existsSync",
    "statSync",
    "readdirSync",
    "realpathSync",
    "EACCES",
    "globalThis.__vent",
  ]) {
    if (!code.includes(token)) throw new Error(`virtual fs missing ${token}`);
  }
  const promises = renderVirtualNodeFsPromisesModule();
  if (!promises.includes("vent-node-fs")) {
    throw new Error("promises module must re-export the fs virtual id");
  }
  equal(typeof VIRTUAL_NODE_FS_PROMISES_ID, "string", "promises id");
});
