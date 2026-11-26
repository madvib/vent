/// <reference types="bun" />
// packages/vent/tests/mirror.test.ts — the vent mirror rule.
//
// Vent is product-blind: `packages/vent/src` never imports Jibe/editor/embed
// product code, selectors, or routes. This scans every source import for the
// leak shapes (`@jibe/` other than the `@jibe.run/vent` self-import, `#jibe-`,
// `jibe-workbench`, `editor-preview`). Source-text assertion is legitimate:
// a deployment invariant, not behavior.
import { test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../src");

function sources(dir: string): Array<string> {
  const out: Array<string> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sources(full));
    } else if (entry.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out.sort();
}

test("vent sources import no product code or selectors", () => {
  const offenders: Array<string> = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    const rel = file.slice(SRC.length + 1);
    for (const [index, line] of text.split("\n").entries()) {
      // Comments document the package name; only imports leak.
      const code = line.split("//")[0] ?? "";
      if (!code.includes("import") && !code.includes("require")) continue;
      if (code.includes("@jibe/") && !code.includes("@jibe.run/vent")) {
        offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
      }
      if (
        code.includes("#jibe-") ||
        code.includes("jibe-workbench") ||
        code.includes("editor-preview")
      ) {
        offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
      }
    }
    // String literals outside imports leak too (selectors, routes).
    for (const [index, line] of text.split("\n").entries()) {
      if (line.trim().startsWith("//")) continue;
      if (
        line.includes("jibe-workbench") ||
        line.includes("editor-preview") ||
        line.includes("#jibe-")
      ) {
        const tag = `${rel}:${index + 1}`;
        if (!offenders.some((o) => o.startsWith(tag))) {
          offenders.push(`${tag}: ${line.trim()}`);
        }
      }
    }
  }
  if (offenders.length > 0) {
    throw new Error(`product leaks in vent sources:\n${offenders.join("\n")}`);
  }
});
