// packages/vent/tests/oss_boundary.test.ts — enforces that Vent stays product-blind and OSS-ready.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { expect, test } from "bun:test";
import { isWorkspaceSourcePath } from "../src/opfs/opfs.ts";

function walkTs(dir: URL): Array<URL> {
  const out: Array<URL> = [];
  for (const name of readdirSync(dir)) {
    const child = new URL(name, dir);
    if (statSync(child).isDirectory()) {
      out.push(...walkTs(new URL(`${name}/`, dir)));
    } else if (name.endsWith(".ts")) {
      out.push(child);
    }
  }
  return out;
}

test("packages/vent/package.json declares zero workspace or product-specific dependencies", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { readonly dependencies?: Record<string, string> };
  const deps = Object.keys(pkg.dependencies ?? {});
  for (const dep of deps) {
    expect(dep.startsWith("@jibe/")).toBe(false);
    expect(dep).not.toBe("jibe.run");
  }
  expect(deps).toContain("@rolldown/browser");
  expect(deps).toContain("sucrase");
  expect(deps).toContain("valibot");
});

test("packages/vent/src contains zero Jibe product vocabulary or namespace leaks", () => {
  const srcRoot = new URL("../src/", import.meta.url);
  const forbidden = [
    "jibe_appdata",
    'from "jibe.run',
    "https://jibe.run",
    "jibe-spec",
    "jibe-workbench",
    "#jibe-",
    "@jibe/sdk",
    "@jibe/editor",
    "@jibe/agent",
    "@jibe/ui",
    "@jibe/embed",
  ];
  for (const file of walkTs(srcRoot)) {
    const text = readFileSync(file, "utf8");
    for (const token of forbidden) {
      expect(text.includes(token)).toBe(false);
    }
  }
});

test("isWorkspaceSourcePath accepts host-configured extraIgnoredPrefixes without hardcoding host namespaces", () => {
  expect(isWorkspaceSourcePath("custom_private/db.sqlite")).toBe(true);
  expect(
    isWorkspaceSourcePath("custom_private/db.sqlite", ["custom_private"]),
  ).toBe(false);
  expect(
    isWorkspaceSourcePath("custom_private/db.sqlite", ["custom_private/"]),
  ).toBe(false);
});
