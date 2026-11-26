// packages/vent/src/page/resolve_workspace.ts — OPFS workspace documents and provider conditions.
//
// Extracted from resolve.ts without behavior change.

import type { ResolveResult, WorkspaceFiles } from "../resolve/mod.ts";
import { providerFromConfig } from "../resolve/mod.ts";
import { isSfcPath } from "../bundle/probe.ts";
import type { OpfsStore } from "../opfs/opfs.ts";
import { isObjectRecord } from "./resolve_shared.ts";
import type { ScopedRegistries } from "./scoped_providers.ts";

/**
 * Maps `vent/resolve` workspace documents onto OPFS paths: `manifest` is
 * `package.json`, `config` is `vent.json`, `lock` is `vent.lock.json`.
 */
export function opfsWorkspaceFiles(store: OpfsStore): WorkspaceFiles {
  const pathOf = (document: "manifest" | "config" | "lock"): string => {
    if (document === "manifest") return "package.json";
    if (document === "config") return "vent.json";
    return "vent.lock.json";
  };
  return {
    read: async (
      document: "manifest" | "config" | "lock",
    ): Promise<ResolveResult<string>> => {
      const result = await store.readText(pathOf(document));
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: "workspace-file-unreadable",
            message: result.error.message,
          },
        };
      }
      return { ok: true, value: result.value };
    },
    write: async (
      document: "manifest" | "config" | "lock",
      text: string,
    ): Promise<ResolveResult<void>> => {
      const result = await store.write(pathOf(document), text);
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: "workspace-file-unreadable",
            message: result.error.message,
          },
        };
      }
      return { ok: true, value: undefined };
    },
  };
}
/**
 * Reads the workspace's provider preference from `vent.json` (`provider` is
 * `"esm.sh"`, `"jspm.io"`, or absent for auto) and detects whether the solid
 * condition applies (`vite.config.ts` or `vent.config.ts` mentions
 * `vite-plugin-solid`, or `package.json` declares `solid-js`). A Vent config
 * `provider` field wins over `vent.json` once evaluated (see `runRebuild`);
 * this pre-eval probe also honors a static `provider: "…"` line in
 * `vent.config.ts` so the common case skips the re-sync.
 */
export async function resolveConditions(store: OpfsStore): Promise<{
  readonly provider: "esm.sh" | "jspm.io";
  readonly conditions: ReadonlyArray<string>;
  readonly scopedRegistries?: ScopedRegistries | undefined;
}> {
  let provider: "esm.sh" | "jspm.io" = "esm.sh";
  let scopedRegistries: Record<string, string> | undefined;
  const config = await store.readText("vent.json");
  if (config.ok) {
    try {
      const parsed: unknown = JSON.parse(config.value);
      if (typeof parsed === "object" && parsed !== null) {
        const fromCfg = providerFromConfig(config.value);
        if (fromCfg !== "auto") {
          provider = fromCfg.kind;
        } else {
          const preferred = isObjectRecord(parsed)
            ? parsed["provider"]
            : undefined;
          if (preferred === "jspm.io") provider = "jspm.io";
        }
        const rawScoped = isObjectRecord(parsed)
          ? parsed["scopedRegistries"]
          : undefined;
        if (
          typeof rawScoped === "object" &&
          rawScoped !== null &&
          !Array.isArray(rawScoped)
        ) {
          const cleanScoped: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawScoped)) {
            if (typeof v === "string" && k.length > 0 && v.length > 0) {
              cleanScoped[k] = v;
            }
          }
          if (Object.keys(cleanScoped).length > 0) {
            scopedRegistries = cleanScoped;
          }
        }
      }
    } catch {
      /* an unreadable vent.json keeps the default provider */
    }
  }
  const conditions: Array<string> = [];
  const ventTs = await store.readText("vent.config.ts");
  const ventJs = ventTs.ok ? null : await store.readText("vent.config.js");
  const ventText = ventTs.ok
    ? ventTs.value
    : ventJs?.ok === true
      ? ventJs.value
      : null;
  const sniffConfigConditions = (source: string): void => {
    if (
      source.includes("vite-plugin-solid") ||
      source.includes("solid-js") ||
      /[^A-Za-z0-9_$]solid\s*\(/.test(source)
    ) {
      conditions.push("solid");
    }
    if (
      source.includes("@vitejs/plugin-vue") ||
      /[^A-Za-z0-9_$]vue\s*\(/.test(source)
    ) {
      conditions.push("vue");
    }
    if (
      source.includes("@sveltejs/vite-plugin-svelte") ||
      /[^A-Za-z0-9_$]svelte\s*\(/.test(source)
    ) {
      conditions.push("svelte");
    }
    if (/[^A-Za-z0-9_$]react\s*\(/.test(source)) {
      conditions.push("react");
    }
  };
  if (ventText !== null) {
    if (ventText.includes('"jspm.io"') || ventText.includes("'jspm.io'")) {
      provider = "jspm.io";
    } else if (ventText.includes('"esm.sh"') || ventText.includes("'esm.sh'")) {
      provider = "esm.sh";
    }
    sniffConfigConditions(ventText);
  }
  const tsConfig = await store.readText("vite.config.ts");
  const jsConfig = tsConfig.ok ? null : await store.readText("vite.config.js");
  const viteText = tsConfig.ok
    ? tsConfig.value
    : jsConfig?.ok === true
      ? jsConfig.value
      : null;
  if (viteText !== null) {
    sniffConfigConditions(viteText);
  }
  const manifest = await store.readText("package.json");
  if (manifest.ok) {
    try {
      const parsed: unknown = JSON.parse(manifest.value);
      if (typeof parsed === "object" && parsed !== null) {
        const deps = isObjectRecord(parsed)
          ? parsed["dependencies"]
          : undefined;
        const devDeps = isObjectRecord(parsed)
          ? parsed["devDependencies"]
          : undefined;
        const hasPkg = (pkg: string): boolean =>
          (typeof deps === "object" &&
            deps !== null &&
            Object.hasOwn(deps, pkg)) ||
          (typeof devDeps === "object" &&
            devDeps !== null &&
            Object.hasOwn(devDeps, pkg));
        if (hasPkg("solid-js") || hasPkg("vite-plugin-solid")) {
          conditions.push("solid");
        }
        if (hasPkg("@vitejs/plugin-vue")) {
          conditions.push("vue");
        }
        if (hasPkg("@sveltejs/vite-plugin-svelte")) {
          conditions.push("svelte");
        }
      }
    } catch {
      /* an unreadable manifest keeps default conditions */
    }
  }
  // Framework workspaces resolve dev-condition builds so their runtime HMR
  // APIs exist (`vue`'s `createRecord`/`reload` live only in the dev
  // build; the prod ESM build exports them as `undefined`). Keys on
  // capability (framework modules present), not on the boundary table — the
  // boundary scan runs post-sync and framework boundaries are codegen'd
  // later, so pre-bundle source can never carry them. Mirrors the solid
  // literal-sniff; `lock.conditions` stays prod-default and `lockCovers`
  // ignores conditions, so no lock churn.
  const listed = await store.list();
  for (const listedPath of listed) {
    if (
      isSfcPath(listedPath) ||
      listedPath.endsWith(".jsx") ||
      listedPath.endsWith(".tsx")
    ) {
      conditions.push("development");
      break;
    }
  }
  return {
    provider,
    conditions: [...new Set(conditions)],
    ...(scopedRegistries === undefined ? {} : { scopedRegistries }),
  };
}
