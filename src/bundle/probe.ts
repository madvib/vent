// packages/vent/src/bundle/probe.ts — the static package compatibility probe.
//
// Classifies a resolved package spec from its registry entry and top-level
// module text alone: no bundler, no WASI, no I/O. Pure ESM is `supported`,
// Tier-2/browser/CJS translations are `seam`, direct refusals or unresolvable
// specs are `refused`. Bun proves this module; Chromium proves the live
// `probePackageCompatibility` bundle trace agrees with it.
import type {
  CompatSeam,
  Diagnostic,
  PackageCompatStatus,
  PackageProbeResult,
} from "./compatibility.ts";
import { classifySpecifier } from "./compatibility.ts";
import type { ImportMap } from "../resolve/mod.ts";
import { unsupportedRanges } from "../resolve/manifest.ts";
import { extractHtmlModuleScripts } from "../sw/paths.ts";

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

const ENTRY_CANDIDATES: ReadonlyArray<string> = [
  "src/main.tsx",
  "src/main.jsx",
  "src/main.ts",
  "src/main.js",
  "src/main.mjs",
  "src/index.tsx",
  "src/index.jsx",
  "src/index.ts",
  "src/index.js",
  "src/index.mjs",
  "src/App.tsx",
  "src/App.jsx",
  "src/App.ts",
];

/**
 * The workspace entry without touching OPFS, lock, or map: HTML module
 * scripts first (Vite convention), conventional `src/` candidates after.
 * Pure of everything but the file map, so the static probe, the pre-sync
 * check, and post-sync bundling agree by construction.
 */
export function discoverEntry(
  files: Readonly<Record<string, string>>,
): string | undefined {
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith(".html")) continue;
    for (const scriptPath of extractHtmlModuleScripts(content)) {
      if (files[scriptPath] !== undefined) return scriptPath;
    }
  }
  return ENTRY_CANDIDATES.find((path) => files[path] !== undefined);
}

/**
 * Workspace file extensions the SFC branch compiles. One table: every
 * `.vue`/`.svelte` membership test in the bundler hangs off this set, so a
 * new single-file-component kind lands in one place. Lives here (not in
 * `single_thread.ts`) because this module is the `@jibe.run/vent/probe` leaf
 * the embed host imports — the toolchain behind `single_thread.ts` must
 * never enter that graph.
 */
export const SFC_EXTENSIONS: ReadonlySet<string> = new Set([".vue", ".svelte"]);

/** `true` when `path` is a single-file-component module the SFC branch owns. */
export function isSfcPath(path: string): boolean {
  return [...SFC_EXTENSIONS].some((ext) => path.endsWith(ext));
}

function entryTextIncludesCjs(text: string): boolean {
  return (
    text.includes("__commonJS") ||
    text.includes("module.exports") ||
    text.includes("exports.")
  );
}

/**
 * Statically classifies a resolved package spec from its registry entry and
 * top-level module text alone.
 */
export function probePackageSpec(input: {
  readonly spec: string;
  readonly name: string;
  readonly version: string | null;
  readonly map: ImportMap;
  readonly missing: ReadonlyArray<string>;
  readonly entryText: string;
}): PackageProbeResult {
  const directVerdict = classifySpecifier(input.name, "package.json");
  if (directVerdict.kind === "refused") {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "refused",
      seams: [],
      diagnostics: [directVerdict.diagnostic],
    };
  }
  const entryUrl = input.map.imports[input.name];
  if (input.missing.length > 0 || entryUrl === undefined) {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "refused",
      seams: [],
      diagnostics: [
        {
          path: "package.json",
          severity: "error",
          code: "resolve-error",
          message: `could not resolve ${input.spec}`,
          remediation: `Pin a browser-resolvable version of ${input.name}, or replace it with a Web Platform API.`,
        },
      ],
    };
  }
  const seams: Array<CompatSeam> = [];
  if (directVerdict.kind === "polyfill") {
    const vfsShim =
      directVerdict.url === "vent://vfs/node:fs" ||
      directVerdict.url === "vent://vfs/node:fs/promises" ||
      directVerdict.url.startsWith("vent://vfs/");
    seams.push(
      vfsShim
        ? {
            kind: "vfs-sandbox",
            specifier: input.name,
            detail:
              "Uses workspace-sandboxed OPFS virtual filesystem (confined to /; paths outside workspace throw EACCES).",
          }
        : {
            kind: "node-polyfill",
            specifier: input.name,
            detail: `Maps ${input.name} to browser polyfill ${directVerdict.url}; verify runtime behavior with a workspace test.`,
          },
    );
  }
  if (entryTextIncludesCjs(input.entryText)) {
    seams.push({
      kind: "cjs-interop",
      specifier: input.name,
      detail:
        "Wrapped from CommonJS to ESM by the registry provider; verify named/default import shape with a workspace test.",
    });
  }
  if (seams.length > 0) {
    return {
      spec: input.spec,
      name: input.name,
      version: input.version,
      status: "seam",
      seams,
      diagnostics: [],
    };
  }
  return {
    spec: input.spec,
    name: input.name,
    version: input.version,
    status: "supported",
    seams: [],
    diagnostics: [],
  };
}

export interface WorkspaceProbeResult {
  readonly status: PackageCompatStatus;
  readonly seams: ReadonlyArray<CompatSeam>;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}

const PROBE_SOURCE_EXTS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ...SFC_EXTENSIONS,
];

const SPEC_PATTERN =
  /\b(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;

function isProbeSource(path: string): boolean {
  return PROBE_SOURCE_EXTS.some((ext) => path.endsWith(ext));
}

function seamForPolyfillUrl(specifier: string, url: string): CompatSeam {
  if (url.startsWith("vent://vfs/")) {
    return {
      kind: "vfs-sandbox",
      specifier,
      detail:
        "Uses workspace-sandboxed OPFS virtual filesystem (confined to /; paths outside workspace throw EACCES).",
    };
  }
  return {
    kind: "node-polyfill",
    specifier,
    detail: `Maps ${specifier} to browser polyfill ${url}; verify runtime behavior with a workspace test.`,
  };
}

/**
 * Pre-flight boundary negotiation over workspace text alone: parses
 * `package.json` dependency names and scans source imports, classifying each
 * specifier through `classifySpecifier`. Zero I/O, zero bundler, zero WASI —
 * safe to run before network resolution or bundling so arbitrary projects and
 * embeds surface Tier-3 refusals in milliseconds.
 */
export function probeWorkspaceCompatibility(
  files: Readonly<Record<string, string>>,
): WorkspaceProbeResult {
  const seams = new Map<string, CompatSeam>();
  const diagnostics: Array<Diagnostic> = [];
  const seenDiagnostics = new Set<string>();
  const pushDiagnostic = (diagnostic: Diagnostic): void => {
    const key = `${diagnostic.code}:${diagnostic.path}:${diagnostic.message}`;
    if (seenDiagnostics.has(key)) return;
    seenDiagnostics.add(key);
    diagnostics.push(diagnostic);
  };

  // SvelteKit server routes are file-path facts, not imports: vent is
  // client-only, so their mere presence refuses by cause.
  for (const path of Object.keys(files)) {
    if (/(^|\/)\+server\.|\+page\.server\.|\+layout\.server\./.test(path)) {
      pushDiagnostic({
        path,
        severity: "error",
        code: "unsupported-server-only",
        message: `Browser workspaces cannot run the SvelteKit server route ${path}: vent is client-only.`,
        remediation: "Serve it from a backend, or move the logic client-side.",
      });
    }
  }

  const manifestText = files["package.json"];
  if (manifestText !== undefined) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      manifest = undefined;
    }
    if (typeof manifest === "object" && manifest !== null) {
      for (const field of ["dependencies", "devDependencies"]) {
        const deps: unknown = fieldOf(manifest, field);
        if (typeof deps !== "object" || deps === null) continue;
        for (const name of Object.keys(deps)) {
          const verdict = classifySpecifier(name, "package.json");
          if (verdict.kind === "refused") {
            pushDiagnostic(verdict.diagnostic);
          } else if (verdict.kind === "polyfill") {
            const seam = seamForPolyfillUrl(name, verdict.url);
            seams.set(`${seam.kind}:${name}`, seam);
          }
        }
      }
      // Non-registry ranges are manifest facts: refuse statically (same
      // code/message the pre-sync runtime check emits) so the badge
      // refuses before any network round.
      for (const [name, range] of Object.entries(
        unsupportedRanges(manifest),
      ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        pushDiagnostic({
          path: "package.json",
          severity: "error",
          code: "unsupported-range",
          message: `${name}@${range} uses a non-registry range vent cannot install (workspace:/catalog:/link:/file:/portal:/npm:)`,
          remediation:
            "Replace it with a registry version range, or seed the workspace package's files directly.",
        });
      }
    }
  }

  for (const [path, text] of Object.entries(files)) {
    if (!isProbeSource(path)) continue;
    SPEC_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SPEC_PATTERN.exec(text)) !== null) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec === undefined || spec === "") continue;
      const verdict = classifySpecifier(spec, path);
      if (verdict.kind === "refused") {
        pushDiagnostic(verdict.diagnostic);
      } else if (verdict.kind === "polyfill") {
        const seam = seamForPolyfillUrl(spec, verdict.url);
        seams.set(`${seam.kind}:${spec}`, seam);
      }
    }
  }
  // Files without an entry refuse statically: a Go-only tree (or any
  // sourceless seed) badges Refused instead of Native-with-blank-preview.
  // An empty workspace is unstarted, not broken: no files, no refusal.
  // Last: specific causes (a refused import, a bad range) surface before
  // the structural one.
  if (Object.keys(files).length > 0 && discoverEntry(files) === undefined) {
    pushDiagnostic({
      path: "src/main.ts",
      severity: "error",
      code: "missing-entry",
      message:
        'no workspace entry found (looked for HTML <script type="module"> or src/main.{tsx,jsx,ts,js,mjs}, src/index.{tsx,jsx,ts,js,mjs}, src/App.{tsx,jsx,ts})',
    });
  }

  return {
    status:
      diagnostics.length > 0
        ? "refused"
        : seams.size > 0
          ? "seam"
          : "supported",
    seams: [...seams.values()],
    diagnostics,
  };
}
