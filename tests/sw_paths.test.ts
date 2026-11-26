// packages/vent/tests/sw_paths.test.ts — bundle-path contract.
// Given the SW URL space, When classified or mapped, Then every route and
// path derivation matches what `answerWorkspace` serves — so the bundler,
// page, SW, and boot can never disagree on `/dist/*` by accident.
import { test } from "bun:test";
import {
  DIAGNOSTICS_OPFS_PATH,
  DIST_URL_PREFIX,
  IMPORTMAP_OPFS_PATH,
  artifactKeyForEntry,
  artifactKeyForFile,
  artifactKeyForModule,
  bundleUrlForArtifactKey,
  classifyWorkspacePath,
  entryNameForModulePath,
  extractHtmlModuleScripts,
  opfsPathForArtifactKey,
  opfsPathForBundleUrl,
  rewriteHtmlModuleScripts,
} from "../src/sw/paths.ts";
import { workspaceNeedsBundler } from "../src/bundle/bundle.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

test("dist prefix is the URL root bundles serve under", () => {
  equal(DIST_URL_PREFIX, "/dist/");
});

test("HTML module script extraction and rewriting follow Vite entry semantics", () => {
  const html = `<!doctype html><html><head><script type="module" src="/vent/vent.js"></script></head><body><script type="module" src="/src/custom.ts"></script><script type="module" src="./pages/about.tsx"></script></body></html>`;
  const scripts = extractHtmlModuleScripts(html);
  equal(scripts.join(","), "src/custom.ts,pages/about.tsx");
  equal(entryNameForModulePath("src/custom.ts"), "custom");
  equal(entryNameForModulePath("pages/about.tsx"), "pages-about");
  const rewritten = rewriteHtmlModuleScripts(
    html,
    (src) => `/dist/${entryNameForModulePath(src)}.js`,
  );
  equal(rewritten.rewroteCount, 2);
  equal(rewritten.html.includes('src="/dist/custom.js"'), true);
  equal(rewritten.html.includes('src="/dist/pages-about.js"'), true);
});

test("diagnostics live beside the bundles in OPFS", () => {
  equal(DIAGNOSTICS_OPFS_PATH, "vent/dist/diagnostics.json");
});

test("/edit classifies as a standard file path, not a hardcoded route", () => {
  const route = classifyWorkspacePath("/edit");
  if (route.kind !== "file")
    throw new Error(`Expected file, got ${route.kind}`);
  equal(route.path, "edit");
});

test("/dist/app.js routes to the app bundle", () => {
  const route = classifyWorkspacePath("/dist/app.js");
  if (route.kind !== "bundle")
    throw new Error(`Expected bundle, got ${route.kind}`);
  equal(route.name, "app.js");
});

test("bare /dist/ is invalid", () => {
  equal(classifyWorkspacePath("/dist/").kind, "invalid");
});

test("/dist/ traversal is invalid", () => {
  equal(classifyWorkspacePath("/dist/../x").kind, "invalid");
});

test("/dist/ nesting is invalid", () => {
  equal(classifyWorkspacePath("/dist/a/b").kind, "invalid");
});

test("/dist/_hmr/<path>.js routes to HMR module artifacts", () => {
  const route = classifyWorkspacePath("/dist/_hmr/src/App.js");
  if (route.kind !== "bundle")
    throw new Error(`Expected bundle, got ${route.kind}`);
  equal(route.name, "_hmr/src/App.js");
  equal(
    opfsPathForBundleUrl("/dist/_hmr/src/App.js"),
    "vent/dist/_hmr/src/App.js",
  );
  // Nesting outside the namespace stays invalid.
  equal(classifyWorkspacePath("/dist/a/b.js").kind, "invalid");
  equal(opfsPathForBundleUrl("/dist/a/b.js"), null);
});

test("/dist/_mod/<hash>.js routes to linked module artifacts", () => {
  const route = classifyWorkspacePath("/dist/_mod/1a2b3c4d.js");
  if (route.kind !== "bundle")
    throw new Error(`Expected bundle, got ${route.kind}`);
  equal(route.name, "_mod/1a2b3c4d.js");
  equal(
    opfsPathForBundleUrl("/dist/_mod/1a2b3c4d.js"),
    "vent/dist/_mod/1a2b3c4d.js",
  );
});

test("/ routes to the workspace index", () => {
  equal(classifyWorkspacePath("/").kind, "index");
});

test("/index.html routes to the workspace index", () => {
  equal(classifyWorkspacePath("/index.html").kind, "index");
});

test("nested index.html is a workspace file, not the index", () => {
  const route = classifyWorkspacePath("/sub/index.html");
  if (route.kind !== "file")
    throw new Error(`Expected file, got ${route.kind}`);
  equal(route.path, "sub/index.html");
});

test("/foo.js routes to a workspace file", () => {
  const route = classifyWorkspacePath("/foo.js");
  if (route.kind !== "file")
    throw new Error(`Expected file, got ${route.kind}`);
  equal(route.path, "foo.js");
});

test("workspace traversal is invalid", () => {
  equal(classifyWorkspacePath("/../x").kind, "invalid");
});

test("entry names mint dist keys", () => {
  equal(artifactKeyForEntry("app"), "dist/app.js");
  equal(artifactKeyForEntry("test"), "dist/test.js");
});

test("file names keep dist keys and gain them otherwise", () => {
  equal(artifactKeyForFile("dist/app.js"), "dist/app.js");
  equal(artifactKeyForFile("app.js"), "dist/app.js");
});

test("module keys mint hashed _mod keys with dedup suffixes", () => {
  const key = artifactKeyForModule("src/shared.ts", new Set());
  equal(key.startsWith("dist/_mod/"), true);
  equal(key.endsWith(".js"), true);
  // Same path re-mints the same key; a taken key gains a suffix.
  equal(artifactKeyForModule("src/shared.ts", new Set()), key);
  equal(artifactKeyForModule("src/shared.ts", new Set([key])) !== key, true);
  // The flattening collision source stays distinct under hashing.
  const first = artifactKeyForModule("src/a-x.ts", new Set());
  const second = artifactKeyForModule("src/a/x.ts", new Set([first]));
  equal(first !== second, true);
});

test("artifact keys map to served bundle URLs", () => {
  equal(bundleUrlForArtifactKey("dist/app.js"), "/dist/app.js");
  equal(
    bundleUrlForArtifactKey("dist/_mod/1a2b3c4d.js"),
    "/dist/_mod/1a2b3c4d.js",
  );
});

test("artifact keys map under vent/dist in OPFS", () => {
  equal(opfsPathForArtifactKey("dist/app.js"), "vent/dist/app.js");
});

test("bundle URLs map to OPFS and reject traversal", () => {
  equal(opfsPathForBundleUrl("/dist/app.js"), "vent/dist/app.js");
  equal(opfsPathForBundleUrl("/dist/"), null);
  equal(opfsPathForBundleUrl("/dist/../x"), null);
  equal(opfsPathForBundleUrl("/dist/a/b"), null);
});

test("importmap lives beside bundles and diagnostics in OPFS", () => {
  equal(IMPORTMAP_OPFS_PATH, "vent/dist/importmap.json");
});
test("workspaceNeedsBundler bundles plain JS linked by relative imports", () => {
  const linked = {
    "package.json": JSON.stringify({ dependencies: {} }),
    "index.html":
      "<!doctype html><html><body><div id='app'></div></body></html>",
    "src/main.js":
      'import { helper } from "./helper.js";\nconsole.log(helper);',
    "src/helper.js": "export const helper = 1;",
  };
  equal(workspaceNeedsBundler(linked, "lazy"), true);
  equal(workspaceNeedsBundler(linked, "off"), false);
});

test("workspaceNeedsBundler bundles JS carrying HMR accept boundaries", () => {
  const hot = {
    "package.json": JSON.stringify({ dependencies: {} }),
    "index.html":
      "<!doctype html><html><body><div id='app'></div></body></html>",
    "src/main.js":
      "console.log(1);\nif (import.meta.hot) import.meta.hot.accept();\n",
  };
  equal(workspaceNeedsBundler(hot, "lazy"), true);
  equal(workspaceNeedsBundler(hot, "off"), false);
});

test("workspaceNeedsBundler skips Rolldown for plain JS/ESM workspaces in lazy and off modes", () => {
  const plainJs = {
    "package.json": JSON.stringify({ dependencies: { preact: "10.25.4" } }),
    "index.html":
      "<!doctype html><html><body><div id='app'></div></body></html>",
    "src/main.js": "import { h } from 'preact'; console.log(h);",
  };
  equal(workspaceNeedsBundler(plainJs, "lazy"), false);
  equal(workspaceNeedsBundler(plainJs, "off"), false);
  equal(workspaceNeedsBundler(plainJs, "eager"), true);

  const tsWorkspace = {
    ...plainJs,
    "src/main.ts": "const x: number = 1; export default x;",
  };
  equal(workspaceNeedsBundler(tsWorkspace, "lazy"), true);
  equal(workspaceNeedsBundler(tsWorkspace, "off"), false);

  const viteWorkspace = {
    ...plainJs,
    "vite.config.js": "export default {};",
  };
  equal(workspaceNeedsBundler(viteWorkspace, "lazy"), true);
});
