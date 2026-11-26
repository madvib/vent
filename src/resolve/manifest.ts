import type { Manifest, ResolveResult } from "./mod.ts";
import { resolveFailure } from "./mod.ts";
import { baseName, parseSpec } from "./spec.ts";

export function emptyManifest(): Manifest {
  return { dependencies: {} };
}

export function declares(manifest: Manifest, name: string): boolean {
  return Object.hasOwn(manifest.dependencies, name);
}

export function declare(
  manifest: Manifest,
  spec: string,
): ResolveResult<Manifest> {
  const trimmed = spec.trim();
  if (trimmed === "" || trimmed.startsWith(".") || trimmed.startsWith("/")) {
    return resolveFailure("malformed-spec", `malformed specifier: ${spec}`);
  }
  const parsed = parseSpec(trimmed);
  const name = parsed.name;
  const range = parsed.range;
  const existing = manifest.dependencies[name];
  return {
    ok: true,
    value: {
      dependencies: {
        ...manifest.dependencies,
        [name]: range ?? existing ?? "*",
      },
    },
  };
}

export function undeclare(
  manifest: Manifest,
  spec: string,
): ResolveResult<Manifest> {
  const name = baseName(parseSpec(spec).name);
  if (!Object.hasOwn(manifest.dependencies, name)) {
    return resolveFailure("not-declared", `package is not declared: ${name}`);
  }
  const dependencies = { ...manifest.dependencies };
  delete dependencies[name];
  return { ok: true, value: { dependencies } };
}

export function declared(manifest: Manifest): Array<string> {
  return Object.keys(manifest.dependencies).sort();
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The dependency specs a fetched package manifest contributes to discovery:
 * every string-ranged `dependencies` entry not excluded by the manifest's
 * `"browser"` field (value `false`, or a string starting with `"."` meaning
 * remapped to a local stub), as `name@range` (`*`/empty range stays bare).
 * Sorted. Non-object manifests and non-object dependency tables contribute
 * nothing. Mirrors the browser adapter's manifest loop; kept here so bun can
 * prove the pure decisions without a JSPM generator.
 */
export function manifestDependencySpecs(manifest: unknown): Array<string> {
  if (!isPlainObject(manifest)) return [];
  const browserField: unknown = manifest["browser"];
  const browserExcluded = new Set<string>();
  if (
    typeof browserField === "object" &&
    browserField !== null &&
    !Array.isArray(browserField)
  ) {
    for (const [key, val] of Object.entries(browserField)) {
      if (val === false || (typeof val === "string" && val.startsWith("."))) {
        browserExcluded.add(key);
      }
    }
  }
  const table: unknown = manifest["dependencies"];
  if (!isPlainObject(table)) return [];
  const deps: Array<string> = [];
  for (const [dep, range] of Object.entries(table)) {
    if (typeof range !== "string" || browserExcluded.has(dep)) continue;
    deps.push(dep);
  }
  deps.sort();
  return deps.map((dep) => {
    const range: unknown = table[dep];
    return range === "*" || range === "" ? dep : `${dep}@${String(range)}`;
  });
}

/**
 * `true` when `name` is a build-time tool vent stubs instead of resolving:
 * the `vite` package (virtual module at config-evaluation time) and its
 * native binding `lightningcss`. Neither can ever resolve in a browser, so
 * neither is declared for discovery — and the demand pass must skip them
 * too, or a config file's `from "vite"` import would resolve-error a
 * package that must never load.
 */
export function isToolchainStub(name: string): boolean {
  return name === "vite" || name === "lightningcss";
}

const NON_REGISTRY_RANGE_PREFIXES: ReadonlyArray<string> = [
  "workspace:",
  "catalog:",
  "link:",
  "file:",
  "portal:",
  "npm:",
];

/**
 * `true` when a manifest range addresses a registry install: semver,
 * tags, and URLs resolve; `workspace:`/`catalog:`/`link:`/`file:`/
 * `portal:` need a monorepo-aware installer and `npm:` aliases are a Deno
 * spelling vent does not speak.
 */
export function isRegistryRange(range: string): boolean {
  return !NON_REGISTRY_RANGE_PREFIXES.some((prefix) =>
    range.startsWith(prefix),
  );
}

/** Non-registry ranges skipped out of `declaredRanges`, by package name. */
export function unsupportedRanges(pkg: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(pkg)) return out;
  for (const field of ["dependencies", "devDependencies"]) {
    const table: unknown = pkg[field];
    if (!isPlainObject(table)) continue;
    for (const [name, range] of Object.entries(table)) {
      if (typeof range !== "string" || range === "") continue;
      if (!isRegistryRange(range)) out[name] = range;
    }
  }
  return out;
}

export function declaredRanges(pkg: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(pkg)) return out;
  for (const field of ["dependencies", "devDependencies"]) {
    const table: unknown = pkg[field];
    if (!isPlainObject(table)) continue;
    for (const [name, range] of Object.entries(table)) {
      if (isToolchainStub(name)) continue;
      if (typeof range !== "string" || range === "") continue;
      if (!isRegistryRange(range)) continue;
      out[name] = range;
    }
  }
  return out;
}
