// packages/vent/src/page/registry_fallback.ts — manifest fallback and provider-error classification.
//
// Extracted from resolve.ts without behavior change.

import { parseSpec, resolvePackageEntry } from "../resolve/mod.ts";
import { manifestDependencySpecs } from "../resolve/manifest.ts";
import { fetchTextWithTimeout } from "./registry_cache.ts";
import { isObjectRecord } from "./resolve_shared.ts";

export function manifestBase(
  url: string,
  name: string,
  version: string,
): string | null {
  const marker = `npm:${name}@${version}`;
  const at = url.lastIndexOf(marker);
  if (at !== -1) return url.slice(0, at + marker.length);
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  return `${origin}/${name}@${version}`;
}

/**
 * Maps a package whose provider traces diverged straight from its manifest:
 * the trace trips on an `exports`-ungated dist file the package actually
 * ships (provider rewrite vs manifest strictness), while the entry itself
 * is a plain file. Fetches `${root}/package.json` on both providers,
 * resolves the `.` entry for the browser env, and returns the entry URL
 * plus the manifest's dependency names for pin edges. Ranges resolve
 * server-side (esm.sh follows `name@range` to the pinned manifest; the
 * returned `version` pins the entry URL so pins stay parseable) — jspm
 * 404s ranged manifests and falls through to the next root. Null when no
 * root yields a readable manifest with a loadable entry and an exact
 * version — the classified error stands.
 */
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** Short provider tag for probe-fault notes (`esm.sh/*`, `esm.sh`, `jspm`). */
function shortHost(root: string): string {
  if (root.includes("ga.jspm.io")) return "jspm";
  if (root.includes("/*")) return "esm.sh/*";
  return "esm.sh";
}

export async function mapManifestFallback(
  spec: string,
  provider: "esm.sh" | "jspm.io",
  preferDev: boolean,
): Promise<
  | {
      readonly name: string;
      readonly url: string;
      readonly deps: Array<string>;
    }
  | { readonly failed: string }
  | null
> {
  const parsed = parseSpec(spec);
  const range = parsed.range ?? "";
  if (!EXACT_VERSION_RE.test(range)) return null;
  const roots =
    provider === "esm.sh"
      ? [
          `https://esm.sh/*${parsed.name}@${range}`,
          `https://ga.jspm.io/npm:${parsed.name}@${range}`,
        ]
      : [
          `https://ga.jspm.io/npm:${parsed.name}@${range}`,
          `https://esm.sh/*${parsed.name}@${range}`,
        ];
  const faults: Array<string> = [];
  for (const root of roots) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(await fetchTextWithTimeout(`${root}/package.json`));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      faults.push(
        `${shortHost(root)}:${/timed out/i.test(message) ? "timeout" : message.slice(0, 40)}`,
      );
      continue;
    }
    if (typeof manifest !== "object" || manifest === null) {
      faults.push(`${shortHost(root)}:non-object`);
      continue;
    }
    const entry = resolvePackageEntry(
      isObjectRecord(manifest) ? manifest["exports"] : undefined,
      preferDev,
    );
    if (entry === null) {
      faults.push(`${shortHost(root)}:no-entry`);
      continue;
    }
    const deps = manifestDependencySpecs(manifest);
    return { name: parsed.name, url: `${root}/${entry.slice(2)}`, deps };
  }
  return { failed: faults.join(",") || "no-roots" };
}

/**
 * Classifies a `generator.install` failure: provider traces diverge on
 * `exports` subpaths (an esm.sh `/*` trace pins a graph whose chunk the
 * manifest does not define), which is retryable on the other provider —
 * everything else is a plain resolve failure. Fetch faults deliberately
 * do NOT retry: a fallback install can succeed optimistically (mapping
 * a dead URL without fetching), converting a loud resolve-time failure
 * into a silent load-time stub that mounts blank instead of failing.
 */
export function classifyProviderError(
  spec: string,
  message: string,
): {
  readonly code: "resolve-subpath" | "resolve-error";
  readonly reason: string;
} {
  if (/No '[^']*' exports subpath/.test(message)) {
    return {
      code: "resolve-subpath",
      reason: `the pinned ${parseSpec(spec).name} build references an exports subpath its manifest does not define (provider trace diverged)`,
    };
  }
  return { code: "resolve-error", reason: message };
}
