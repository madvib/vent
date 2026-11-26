// packages/vent/src/bundle/single_thread_scan.ts — import-specifier scan,
// data-URL helpers, and the sucrase TS/JSX fallback for the single-threaded
// bundler pipeline.

import { transform as sucraseTransform } from "sucrase";

export function toDataModuleUrl(
  code: string,
  base64Encode: (bytes: Uint8Array) => string,
): string {
  const bytes = new TextEncoder().encode(code);
  return `data:text/javascript;base64,${base64Encode(bytes)}`;
}

// Import/export specifier scan shared by the workspace linker and the
// registry linker. `from` needs word boundaries, not whitespace: minified
// registry builds emit `import{…}from"…"` with no spaces, and the old
// `\s+from\s+` scan silently skipped them — leaving bare specifiers that
// fail under data-URL import. The `from`-clause scan must not cross a
// quote or semicolon: otherwise a side-effect `import "x"` followed by
// `import … from "y"` matches once, swallowing `x` and rewriting only `y`.
export const IMPORT_SPECIFIER_RE =
  /(\b(?:import|export)\b\s*(?:[^"';]*?\bfrom\b\s*)?["'])([^"';]+)(["'])/g;

/** All import/export specifiers in `code` (shared scan, no rewriting). */
export function collectImportSpecifiers(code: string): ReadonlyArray<string> {
  IMPORT_SPECIFIER_RE.lastIndex = 0;
  const out: Array<string> = [];
  for (const match of code.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[2];
    if (spec !== undefined && !out.includes(spec)) out.push(spec);
  }
  IMPORT_SPECIFIER_RE.lastIndex = 0;
  return out;
}

export function cssInjectionModule(modulePath: string, css: string): string {
  const idJson = JSON.stringify(modulePath);
  const cssJson = JSON.stringify(css);
  return `if (typeof document !== "undefined") {\n  let el = document.querySelector("style[data-vent-css=" + JSON.stringify(${idJson}) + "]");\n  if (!el) {\n    el = document.createElement("style");\n    el.setAttribute("data-vent-css", ${idJson});\n    document.head.appendChild(el);\n  }\n  el.textContent = ${cssJson};\n}\nexport default ${cssJson};\n`;
}
/**
 * Framework-agnostic TS/JSX fallback: sucrase classic lowering (emits
 * `React.createElement`, so callers keep the existing `import React`
 * auto-prepend). `production: true` drops `__self__`/`__source__` debug props.
 * `disableESTransforms` preserves modern syntax for the browser target.
 * Framework `.jsx`/`.tsx` normally compiles through the workspace's own
 * compiler before reaching here; this path serves plain TS, unknown
 * frameworks, and virtual modules. Throws never escape: keystroke saves
 * send syntactically broken files (unclosed tags/braces/strings) and the
 * source passes through verbatim — garbage in, servable out; the child
 * overlay owns the error, never a hung tab.
 */
export function transpileTsx(source: string): string {
  try {
    return sucraseTransform(source, {
      transforms: ["jsx", "typescript"],
      jsxRuntime: "classic",
      production: true,
      disableESTransforms: true,
    }).code;
  } catch {
    return source;
  }
}

/**
 * Fetches registry bytes with a 30s timeout and one retry: matches the
 * registry's own `fetchTextWithTimeout` bound (duplicated here because
 * `single_thread.ts` cannot import the page-only resolve module).
 */
export async function fetchRegistryText(url: string): Promise<string> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`registry fetch failed: ${url} (${response.status})`);
      }
      return await response.text();
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`registry fetch failed: ${url}`);
}
