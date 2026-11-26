// packages/vent/src/bundle/env_plugin.ts — the env-inlining Rolldown plugin.
//
// A workspace that reads env ships resolved literals, never `import.meta.env`
// lookups that throw at runtime. Secret names and ungated names refuse with a
// diagnostic instead of leaking or shipping a module that crashes.

import type { Plugin as RolldownPlugin } from "@rolldown/browser";
import type { Diagnostic } from "./compatibility.ts";

export interface BundleEnv {
  readonly mode: "development" | "production";
  readonly values: Readonly<Record<string, string>>;
  readonly expose?: ReadonlyArray<string>;
  readonly secrets?: ReadonlyArray<string>;
}

const ENV_ACCESS = /import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g;

function literalOf(value: string): string {
  return JSON.stringify(value);
}

/**
 * Inlines a module's env accesses against the capability. Returns the
 * rewritten code, or null when the module touches no env at all.
 */
export function inlineEnv(
  path: string,
  code: string,
  env: BundleEnv,
  diagnostics: Array<Diagnostic>,
): string | null {
  ENV_ACCESS.lastIndex = 0;
  if (!ENV_ACCESS.test(code)) return null;
  ENV_ACCESS.lastIndex = 0;
  const exposed = new Set(env.expose ?? []);
  const secrets = new Set(env.secrets ?? []);
  return code.replace(ENV_ACCESS, (access, name: string) => {
    if (name === "MODE") return literalOf(env.mode);
    if (name === "DEV") return env.mode === "development" ? "true" : "false";
    if (name === "PROD") return env.mode === "production" ? "true" : "false";
    // Vite built-ins with platform-fixed values: the base is always root
    // and SSR is never on — inline, never demand exposure. `SSR` reads via
    // `import.meta.env.SSR`, not the bare `import.meta.SSR` some templates
    // also test (that spelling is untouched here and stays falsy-free).
    if (name === "BASE_URL") return literalOf("/");
    if (name === "SSR") return "false";
    if (secrets.has(name)) {
      diagnostics.push({
        path,
        severity: "error",
        code: "secret-env",
        message: `${path} reads the secret ${name}: secrets never ship to the browser.`,
        remediation:
          "Move the secret read to the origin worker and pass only derived values through exposed env.",
      });
      return access;
    }
    if (Object.hasOwn(env.values, name) && exposed.has(name)) {
      return literalOf(env.values[name] ?? "");
    }
    diagnostics.push({
      path,
      severity: "error",
      code: "uninlined-env",
      message: `${path} reads import.meta.env.${name} with no exposed value.`,
      remediation: `Expose ${name} through the workspace env capability or remove the access.`,
    });
    return access;
  });
}

/**
 * Creates the env Rolldown plugin. A standard `RolldownPlugin` passed
 * straight into `rolldown({ plugins })` — no shadow wrapper, no pre-pass.
 */
export function createEnvPlugin(
  env: BundleEnv,
  diagnostics: Array<Diagnostic>,
): RolldownPlugin {
  return {
    name: "vent:env",
    transform(code: string, id: string): string | null {
      return inlineEnv(id, code, env, diagnostics);
    },
  };
}

/**
 * Creates the hot-runtime rewrite plugin: `import.meta.hot` becomes the
 * page accessor (`globalThis.__ventHot.hotFor(<module id>)`), since the
 * child realm has no Vite client to provide it. Mirrors the
 * single-thread fallback's rewrite (same literal, same accessor) so both
 * engine paths emit identical hot code. Returns null for modules without
 * the literal (no-op, no cost).
 */
export function createHotRewritePlugin(): RolldownPlugin {
  return {
    name: "vent:hot-rewrite",
    transform(code: string, id: string): string | null {
      if (!code.includes("import.meta.hot")) return null;
      // Lazy accessor: module top-level runs in realms without the prelude
      // (isolated boot page evaluating plugin-injected accepts has no
      // child, hence no `__ventHot`). `hotFor` creates the record on
      // first touch, so deferring the lookup is behavior-identical where
      // the prelude exists and defined-but-absent where it does not.
      return (
        `const import_meta_hot = globalThis.__ventHot === undefined ? undefined : globalThis.__ventHot.hotFor(${JSON.stringify(id)});\n` +
        code.replace(/\bimport\.meta\.hot\b/g, "import_meta_hot")
      );
    },
  };
}
