// packages/vent/tests/toolchain.test.ts — enforces that Vent's single-thread
// bundler stays framework-blind with zero hardcoded Babel/Solid/React CDN URLs.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { bundleWorkspace } from "../src/bundle/bundle.ts";

test("single_thread bundler contains zero hardcoded Babel, Solid, or React Refresh CDN fallbacks", () => {
  const dir = new URL("../src/bundle/", import.meta.url);
  const files = readdirSync(dir).filter(
    (f) => f.startsWith("single_thread") && f.endsWith(".ts"),
  );
  const forbidden = [
    "@babel/standalone",
    "babel-preset-solid",
    "solid-refresh",
    "react-refresh",
  ];
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    for (const token of forbidden) {
      expect(src.includes(token)).toBe(false);
    }
  }
});

test("workspace transform plugins run before Sucrase lowering in lite engine", async () => {
  const out = await bundleWorkspace({
    entries: { app: "src/main.tsx" },
    files: {
      "package.json": JSON.stringify({ dependencies: {} }),
      "src/main.tsx": `export const view = <hello />;\n`,
    },
    map: { imports: {} },
    plugins: [
      {
        name: "custom-jsx-plugin",
        transform(code: string, id: string) {
          if (!id.endsWith(".tsx")) return null;
          return code.replace("<hello />", '"transformed-by-plugin"');
        },
      },
    ],
    fetch: async () => "",
    env: { mode: "development", values: {} },
    engine: "lite",
  });
  expect(out.diagnostics).toEqual([]);
  expect(out.artifacts["dist/app.js"]).toContain("transformed-by-plugin");
});
