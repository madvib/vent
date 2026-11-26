// `DIAGNOSTIC_CODES` below is the shared code list other modules derive from;
// the string-union `DiagnosticCode` stays assignable from any of its members.
//
// Tier 1 runs, Tier 2 shims, Tier 3 refuses with a structured diagnostic the
// The editor renders. This module is pure: no bundler, no I/O, no registry.
import { NODE_PROCESS_URL } from "./node_process.ts";

export type DiagnosticCode =
  | "unsupported-node-builtin"
  | "unsupported-native-addon"
  | "unsupported-server-plugin"
  | "unsupported-server-only"
  | "secret-env"
  | "uninlined-env"
  | "resolve-error"
  | "resolve-subpath"
  | "unsupported-range"
  | "resolve-warning"
  | "missing-entry"
  | "missing-compiler"
  | "bundle-error"
  | "plugin-warning"
  | "type-error";

export const DIAGNOSTIC_CODES = [
  "unsupported-node-builtin",
  "unsupported-native-addon",
  "unsupported-server-plugin",
  "unsupported-server-only",
  "secret-env",
  "uninlined-env",
  "resolve-error",
  "resolve-subpath",
  "unsupported-range",
  "resolve-warning",
  "missing-entry",
  "missing-compiler",
  "bundle-error",
  "plugin-warning",
  "type-error",
] as const;

export interface DiagnosticFix {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface Diagnostic {
  readonly path: string;
  readonly severity: "error" | "warn";
  readonly code: DiagnosticCode | (string & {});
  readonly message: string;
  readonly remediation?: string | undefined;
  readonly source?: string | undefined;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  readonly endLine?: number | undefined;
  readonly endColumn?: number | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly fix?: DiagnosticFix | undefined;
}

export const PACKAGE_COMPAT_STATUSES = [
  "supported",
  "seam",
  "refused",
] as const;
export type PackageCompatStatus = (typeof PACKAGE_COMPAT_STATUSES)[number];

export const COMPAT_SEAM_KINDS = [
  "vfs-sandbox",
  "node-polyfill",
  "browser-condition",
  "cjs-interop",
  "mixed-vite-plugin",
] as const;
export type CompatSeamKind = (typeof COMPAT_SEAM_KINDS)[number];

export interface CompatSeam {
  readonly kind: CompatSeamKind;
  readonly specifier: string;
  readonly detail: string;
}

export interface PackageProbeResult {
  readonly spec: string;
  readonly name: string;
  readonly version: string | null;
  readonly status: PackageCompatStatus;
  readonly seams: ReadonlyArray<CompatSeam>;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}

export type SpecVerdict =
  | { readonly kind: "allowed" }
  | { readonly kind: "polyfill"; readonly url: string }
  | { readonly kind: "refused"; readonly diagnostic: Diagnostic };

/** Tier 2 seams: esm.sh node builds plus the workspace-sandboxed VFS. */
export const POLYFILLABLE_KEYS: ReadonlyArray<string> = [
  "node:path",
  "node:url",
  "node:events",
  "node:buffer",
  "node:util",
  "node:assert",
  "node:module",
  "node:querystring",
  "node:process",
  "node:fs",
  "node:fs/promises",
  "path",
  "url",
  "events",
  "buffer",
  "util",
  "assert",
  "querystring",
  "process",
  "fs",
  "fs/promises",
];
const POLYFILLABLE: Readonly<Record<string, string>> = {
  "node:path": "https://esm.sh/node/path.mjs",
  "node:url": "https://esm.sh/node/url.mjs",
  "node:events": "https://esm.sh/node/events.mjs",
  "node:buffer": "https://esm.sh/node/buffer.mjs",
  "node:util": "https://esm.sh/node/util.mjs",
  "node:assert": "https://esm.sh/node/assert.mjs",
  "node:module": "https://esm.sh/node/module.mjs",
  "node:querystring": "https://esm.sh/node/querystring.mjs",
  "node:process": NODE_PROCESS_URL,
  "node:fs": "vent://vfs/node:fs",
  "node:fs/promises": "vent://vfs/node:fs/promises",
  path: "https://esm.sh/node/path.mjs",
  url: "https://esm.sh/node/url.mjs",
  events: "https://esm.sh/node/events.mjs",
  buffer: "https://esm.sh/node/buffer.mjs",
  util: "https://esm.sh/node/util.mjs",
  assert: "https://esm.sh/node/assert.mjs",
  querystring: "https://esm.sh/node/querystring.mjs",
  process: NODE_PROCESS_URL,
  fs: "vent://vfs/node:fs",
  "fs/promises": "vent://vfs/node:fs/promises",
};

/** `node:` builtins with no browser meaning: no sockets, OS, or escapes. */
export const REFUSED_BUILTIN_KEYS: ReadonlyArray<string> = [
  "node:child_process",
  "node:net",
  "node:tls",
  "node:http2",
  "node:worker_threads",
  "node:cluster",
  "node:dgram",
  "node:v8",
  "node:os",
  "node:crypto",
  "node:vm",
  "node:http",
  "node:https",
  "node:zlib",
  "node:stream",
  "node:timers",
  "node:perf_hooks",
  "node:readline",
  "node:repl",
  "node:tty",
];
const REFUSED_BUILTINS: ReadonlyArray<string> = [
  ...REFUSED_BUILTIN_KEYS,
  ...REFUSED_BUILTIN_KEYS.map((key) => key.slice("node:".length)),
];

export const NATIVE_ONLY_KEYS: ReadonlyArray<string> = [
  "sharp",
  "better-sqlite3",
  "bcrypt",
  "@parcel/watcher",
  "lightningcss",
  "fsevents",
  "electron",
];
const NATIVE_ONLY: ReadonlyArray<string> = [...NATIVE_ONLY_KEYS];

function isHttpUrl(source: string): boolean {
  return source.startsWith("http://") || source.startsWith("https://");
}

function baseName(specifier: string): string {
  const cut = specifier.search(/[?#]/);
  const clean = cut === -1 ? specifier : specifier.slice(0, cut);
  if (clean.startsWith("node:")) return clean;
  const slash = clean.indexOf("/");
  if (!clean.startsWith("@") && slash !== -1) return clean.slice(0, slash);
  if (clean.startsWith("@")) {
    const second = clean.indexOf("/", slash + 1);
    if (second !== -1) return clean.slice(0, second);
  }
  return clean;
}
function shimFromEsmShNodePath(source: string): string | null {
  const prefix = "/node/";
  const suffix = ".mjs";
  if (!source.startsWith(prefix) || !source.endsWith(suffix)) return null;
  const stem = source.slice(prefix.length, -suffix.length);
  if (stem === "fs") return "vent://vfs/node:fs";
  if (stem === "fs/promises") return "vent://vfs/node:fs/promises";
  if (stem === "" || stem.includes("/")) return null;
  const polyfill = POLYFILLABLE[`node:${stem}`];
  return polyfill ?? null;
}

/**
 * Classifies an import specifier at the compatibility boundary. Relative and
 * root-relative paths are the workspace's own files; bare names resolve
 * through the registry map; `node:` and native addons hit Tier 2/3.
 */
export interface ClassifyOptions {
  /**
   * Config-evaluation context (`vite.config.ts` bundling): compiler
   * internals (`@babel/core`'s config-chain lookup) reach for `node:module`
   * without ever touching a filesystem when `configFile: false` is set.
   * URL importers there shim that one builtin; workspace-path importers
   * still refuse. The app bundle never needs the special case because
   * `node:fs`/`node:fs/promises` ride the workspace VFS shim everywhere.
   */
  readonly configContext?: boolean;
}

export function classifySpecifier(
  specifier: string,
  importer: string,
  options: ClassifyOptions = {},
): SpecVerdict {
  // A relative `.node` binary is still a native addon, not workspace source.
  if (specifier.endsWith(".node")) {
    return {
      kind: "refused",
      diagnostic: {
        path: importer,
        severity: "error",
        code: "unsupported-native-addon",
        message: `Browser workspaces cannot load the native addon ${specifier}.`,
        remediation:
          "Use a WebAssembly or Web Platform equivalent (e.g. @jsquash/*, sql.js, crypto.subtle).",
      },
    };
  }
  // esm.sh rewrites `node:*` to a `/node/*.mjs` URL inside traced graphs;
  // that spelling still names the same builtin, not a workspace file.
  const esmShim = shimFromEsmShNodePath(specifier);
  if (esmShim !== null) return { kind: "polyfill", url: esmShim };
  if (specifier.startsWith("/node/") && specifier.endsWith(".mjs")) {
    const stem = specifier.slice("/node/".length, -".mjs".length);
    const bare = stem.includes("/") ? null : `node:${stem}`;
    if (bare !== null && REFUSED_BUILTINS.includes(bare)) {
      return {
        kind: "refused",
        diagnostic: {
          path: importer,
          severity: "error",
          code: "unsupported-node-builtin",
          message: `Browser workspaces cannot import ${bare} (no POSIX filesystem, raw sockets, or OS processes).`,
          remediation: `Use Web Platform APIs (fetch, WebSocket, crypto.subtle) or OPFS workspaceRead/workspaceWrite instead of ${bare}.`,
        },
      };
    }
  }
  if (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("file:") ||
    specifier.startsWith("/") ||
    isHttpUrl(specifier) ||
    specifier.startsWith("\0")
  ) {
    return { kind: "allowed" };
  }
  const polyfill = POLYFILLABLE[specifier];
  if (polyfill !== undefined) {
    // Tier-2 seam by bare name or `node:` prefix: sandbox VFS for `node:fs`,
    // esm.sh node builds for the data-structure helpers. Registry code and
    // workspace code alike take the same seam.
    return { kind: "polyfill", url: polyfill };
  }
  if (specifier.startsWith("node:") || REFUSED_BUILTINS.includes(specifier)) {
    // Config-evaluation compilers (`@babel/core` inside `vite-plugin-solid`)
    // import `node:module` for config lookup that never reaches a
    // filesystem when `configFile: false, babelrc: false` is set. Shim that
    // registry-internal import; user workspace code still refuses below.
    if (
      options.configContext === true &&
      (isHttpUrl(importer) || importer.startsWith("\0"))
    ) {
      const bare = specifier.startsWith("node:")
        ? specifier.slice("node:".length)
        : specifier;
      if (bare === "module") {
        return { kind: "polyfill", url: "https://esm.sh/node/module.mjs" };
      }
    }
    return {
      kind: "refused",
      diagnostic: {
        path: importer,
        severity: "error",
        code: "unsupported-node-builtin",
        message: `Browser workspaces cannot import ${specifier} (no POSIX filesystem, raw sockets, or OS processes).`,
        remediation: `Use Web Platform APIs (fetch, WebSocket, crypto.subtle) or OPFS workspaceRead/workspaceWrite instead of ${specifier}.`,
      },
    };
  }
  if (NATIVE_ONLY.includes(baseName(specifier))) {
    return {
      kind: "refused",
      diagnostic: {
        path: importer,
        severity: "error",
        code: "unsupported-native-addon",
        message: `Browser workspaces cannot load the native addon ${specifier}.`,
        remediation:
          "Use a WebAssembly or Web Platform equivalent (e.g. @jsquash/*, sql.js, crypto.subtle).",
      },
    };
  }
  // SvelteKit server modules and Deno npm: aliases need a server runtime
  // or a Deno resolver; vent runs browser ESM only.
  if (
    specifier.startsWith("$app/") ||
    specifier === "$app" ||
    specifier.startsWith("$service-worker")
  ) {
    return {
      kind: "refused",
      diagnostic: {
        path: importer,
        severity: "error",
        code: "unsupported-server-only",
        message: `Browser workspaces cannot import ${specifier}: SvelteKit server modules need a server runtime vent does not provide.`,
        remediation:
          "Move data loading to client-side fetch or a reachable API; vent runs browser ESM only.",
      },
    };
  }
  if (specifier.startsWith("npm:")) {
    return {
      kind: "refused",
      diagnostic: {
        path: importer,
        severity: "error",
        code: "unsupported-server-only",
        message: `Browser workspaces cannot resolve Deno npm: aliases (${specifier}): vent uses browser ESM registries.`,
        remediation:
          "Pin a browser-resolvable version via package.json dependencies.",
      },
    };
  }
  return { kind: "allowed" };
}
