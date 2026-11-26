// packages/vent/src/page/scoped_providers.ts — custom provider routing for scoped registries.
//
// Extracted from resolve.ts without behavior change.

import { fetchTextWithTimeout } from "./registry_cache.ts";
import { isObjectRecord } from "./resolve_shared.ts";

export type ScopedRegistries = Readonly<Record<string, string>>;

export function buildScopedProviders(
  scopedRegistries: ScopedRegistries | undefined,
): {
  readonly providers: Record<string, string>;
  readonly customProviders: Record<string, Record<string, unknown>>;
} | null {
  if (scopedRegistries === undefined) return null;
  const entries = Object.entries(scopedRegistries).filter(
    ([scope, base]) => scope.length > 0 && base.length > 0,
  );
  if (entries.length === 0) return null;
  const providers: Record<string, string> = {};
  const customProviders: Record<string, Record<string, unknown>> = {};
  const exactPkgRe = /^((?:@[^/\\%@]+\/)?[^./\\%@][^/\\%@]*)@([^/]+)(\/.*)?$/;
  let index = 0;
  for (const [scope, rawBase] of entries) {
    const providerName = `vent-scoped-${index++}`;
    const base = rawBase.replace(/\/+$/, "");
    const prefix = `${base}/npm:`;
    providers[scope] = providerName;
    customProviders[providerName] = {
      pkgToUrl(pkg: {
        readonly name: string;
        readonly version: string;
      }): `${string}/` {
        return `${prefix}${pkg.name}@${pkg.version}/`;
      },
      parseUrlPkg(
        url: string,
      ): { registry: string; name: string; version: string } | undefined {
        if (!url.startsWith(prefix)) return undefined;
        const match = exactPkgRe.exec(url.slice(prefix.length));
        const name = match?.[1];
        const version = match?.[2];
        if (name !== undefined && version !== undefined) {
          return { registry: "npm", name, version };
        }
        return undefined;
      },
      async resolveLatestTarget(target: {
        readonly registry: string;
        readonly name: string;
        readonly range: {
          bestMatch?: (versions: string[], unstable?: boolean) => unknown;
        };
        readonly unstable: boolean;
      }): Promise<{ registry: string; name: string; version: string } | null> {
        const metaText = await fetchTextWithTimeout(
          `${base}/${encodeURIComponent(target.name)}`,
        );
        const meta: unknown = JSON.parse(metaText);
        const versionsObj = isObjectRecord(meta) ? meta["versions"] : null;
        const versions =
          typeof versionsObj === "object" && versionsObj !== null
            ? Object.keys(versionsObj)
            : [];
        if (typeof target.range?.bestMatch === "function") {
          const matched = target.range.bestMatch(versions, target.unstable);
          if (matched !== null && matched !== undefined) {
            return {
              registry: target.registry,
              name: target.name,
              version: String(matched),
            };
          }
        }
        const rawRange = String(target.range ?? "");
        if (versions.includes(rawRange)) {
          return {
            registry: target.registry,
            name: target.name,
            version: rawRange,
          };
        }
        return null;
      },
    };
  }
  return { providers, customProviders };
}
