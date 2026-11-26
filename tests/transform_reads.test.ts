// packages/vent/tests/transform_reads.test.ts — config-eval read tracking.
//
// Given the workspace VFS, When content reads succeed, Then `onRead` reports
// each normalized path (the client keys the config cache on the collected
// read-set); misses, probes, and metadata never report. Full config
// evaluation runs only in Chromium (`tests/browser/transform-reads.test.ts`):
// `@rolldown/browser` WASI has no bun host.
import { expect, test } from "bun:test";
import {
  createWorkspaceNodeFs,
  renderVirtualNodeFsModule,
} from "../src/bundle/node_vfs.ts";

test("successful reads report the normalized path through onRead", async () => {
  const seen: Array<string> = [];
  const fs = createWorkspaceNodeFs(
    { "theme.json": JSON.stringify({ bg: "industrial" }) },
    { onRead: (path) => seen.push(path) },
  );
  fs.readFileSync("theme.json", "utf8");
  fs.readFileSync("/theme.json", "utf8");
  await fs.promises.readFile("./sub/../theme.json", "utf8");
  expect(seen).toEqual(["theme.json", "theme.json", "theme.json"]);
});

test("misses, probes, and metadata never report", () => {
  const seen: Array<string> = [];
  const fs = createWorkspaceNodeFs(
    { "theme.json": "{}" },
    {
      configContext: true,
      compilerProbePaths: ["solid-refresh"],
      onRead: (path) => seen.push(path),
    },
  );
  try {
    fs.readFileSync("missing.json", "utf8");
  } catch {
    /* expected ENOENT */
  }
  fs.readFileSync("solid-refresh", "utf8");
  fs.existsSync("theme.json");
  fs.statSync("theme.json");
  fs.copyFileSync("theme.json", "theme-copy.json");
  expect(seen).toEqual(["theme.json"]);
});

test("the rendered template reports reads to the collection global", () => {
  const code = renderVirtualNodeFsModule({ "theme.json": "{}" });
  if (!code.includes("__ventConfigReadSet")) {
    throw new Error("virtual fs must report reads to __ventConfigReadSet");
  }
});
