// packages/vent/src/bundle/node_vfs_paths.ts — workspace sandbox path normalization and error helpers.
//
// Pure helpers behind the `node:fs` sandbox (`node_vfs_fs.ts`); the rendered
// browser template (`node_vfs_render.ts`) inlines its own copies.

const HOST_ROOTS: ReadonlyArray<string> = [
  "/etc/",
  "/proc/",
  "/sys/",
  "/dev/",
  "/var/",
  "/usr/",
  "/bin/",
  "/sbin/",
  "/home/",
  "/root/",
  "/tmp/",
];

const DRIVE_RE = /^[a-zA-Z]:[\\/]/;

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

function escapeError(rawPath: string): Error {
  const error = new Error(
    `EACCES: permission denied, path escapes workspace sandbox: ${rawPath}`,
  );
  Object.defineProperty(error, "code", {
    value: "EACCES",
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return error;
}

function enoentError(path: string): Error {
  const error = new Error(`ENOENT: no such file or directory, ${path}`);
  Object.defineProperty(error, "code", {
    value: "ENOENT",
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return error;
}

/**
 * Normalizes a `node:fs` path against the workspace root. `URL` instances and
 * `file://` strings unwrap first; relative segments resolve against `/`.
 * Returns `{ escaped: true }` for sandbox escapes, else `{ escaped: false,
 * normalized }` where `normalized` is the root-relative key (`""` = root).
 */
function normalizeSandboxPath(raw: unknown): {
  readonly normalized: string;
  readonly escaped: boolean;
} {
  let text: string;
  if (typeof raw === "string") {
    text = raw;
  } else {
    const href: unknown = fieldOf(raw, "href");
    text = typeof href === "string" ? href : String(raw);
  }
  if (text.startsWith("file://")) {
    try {
      text = decodeURIComponent(new URL(text).pathname);
    } catch {
      text = text.slice("file://".length);
    }
  }
  const escapedDrive = DRIVE_RE.test(text);
  const absolute = text.startsWith("/");
  const segments = text.split("/");
  const out: Array<string> = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) {
        return { normalized: "", escaped: true };
      }
      out.pop();
      continue;
    }
    out.push(segment);
  }
  const relative = out.join("/");
  if (relative === "appdata" || relative.startsWith("appdata/")) {
    return { normalized: relative, escaped: true };
  }
  if (absolute) {
    if (escapedDrive) {
      return { normalized: relative, escaped: true };
    }
    for (const root of HOST_ROOTS) {
      if (text === root.slice(0, -1) || text.startsWith(root)) {
        return { normalized: relative, escaped: true };
      }
    }
  } else if (escapedDrive) {
    return { normalized: relative, escaped: true };
  }
  return { normalized: relative, escaped: false };
}

function decodeWriteData(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) {
    return new TextDecoder().decode(data);
  }
  return String(data);
}

export {
  decodeWriteData,
  enoentError,
  escapeError,
  fieldOf,
  normalizeSandboxPath,
};
