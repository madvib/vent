// packages/vent/tests/hmr.test.ts — HMR boundary detection + walk tests.
//
// Ported from the archive (`archive/vent/packages/bundler/hmr-boundaries.test.ts`
// cases; the DevBundle passthrough case has no counterpart here — boundaries
// ride `BundleWorkspaceOutput`, covered by the browser HMR suite instead).
// Hand-authored file maps plus expected boundaries: the scanner must find
// the exact `import.meta.hot.accept(` literal (bare/callback self-accept,
// string/array dep resolution), ignore aliases/computed calls/comments, and
// never throw on malformed input.
import { test } from "bun:test";
import {
  detectHmrBoundaries,
  hmrShouldReload,
  hmrWalk,
  type HmrBoundaries,
} from "../src/bundle/hmr.ts";

function equalBoundaries(
  actual: HmrBoundaries,
  expected: HmrBoundaries,
  what: string,
): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`Expected ${what} to be ${e}, got ${a}`);
  }
}

function equal(actual: unknown, expected: unknown, what: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`Expected ${what} to be ${e}, got ${a}`);
  }
}

test("bare accept() is a self boundary", () => {
  const files = { "src/main.js": "import.meta.hot.accept();\n" };
  const found = detectHmrBoundaries(files);
  equalBoundaries(found, { "src/main.js": { self: true, deps: [] } }, "bare");
});

test("accept(cb) is a self boundary", () => {
  const files = {
    "src/a.js": "import.meta.hot.accept(() => {});\n",
    "src/b.js": "function onHot() {}\nimport.meta.hot.accept(onHot);\n",
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(
    found,
    {
      "src/a.js": { self: true, deps: [] },
      "src/b.js": { self: true, deps: [] },
    },
    "callbacks",
  );
});

test("accept(dep, cb) resolves the raw specifier to a workspace path", () => {
  const files = {
    "src/main.js": 'import.meta.hot.accept("./dep", () => {});\n',
    "src/dep.js": "export const dep = 1;\n",
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(
    found,
    { "src/main.js": { self: false, deps: ["src/dep.js"] } },
    "dep",
  );
});

test("accept([deps], cb) resolves every entry", () => {
  const files = {
    "src/main.js":
      "import.meta.hot.accept(['./a.js', \"./b.js\"], () => {});\n",
    "src/a.js": "export const a = 1;\n",
    "src/b.js": "export const b = 2;\n",
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(
    found,
    { "src/main.js": { self: false, deps: ["src/a.js", "src/b.js"] } },
    "deps",
  );
});

test("aliased accept records nothing", () => {
  const files = {
    "src/main.js":
      "const hot = import.meta.hot;\nif (hot) {\n  hot.accept();\n}\n",
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(found, {}, "alias");
});

test("dynamic accept records nothing", () => {
  const files = {
    "src/main.js": 'const m = "accept";\nimport.meta.hot[m]();\n',
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(found, {}, "dynamic");
});

test("unresolvable dep drops the dep but keeps the boundary", () => {
  const files = {
    "src/main.js": 'import.meta.hot.accept("./missing.js", () => {});\n',
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(
    found,
    { "src/main.js": { self: false, deps: [] } },
    "missing",
  );
});

test("comments and strings never register", () => {
  const files = {
    "src/main.js":
      '// import.meta.hot.accept()\nconst s = "import.meta.hot.accept()";\n',
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(found, {}, "comments");
});

test("bare specifiers never resolve to workspace paths", () => {
  const files = {
    "src/main.js": 'import.meta.hot.accept("vue", () => {});\n',
  };
  const found = detectHmrBoundaries(files);
  equalBoundaries(found, { "src/main.js": { self: false, deps: [] } }, "bare");
});

test("walk: self-accepting module takes its own change", () => {
  const boundaries: HmrBoundaries = {
    "src/main.js": { self: true, deps: [] },
  };
  equal(
    hmrWalk("src/main.js", 7, boundaries),
    [
      {
        type: "js-update",
        path: "src/main.js",
        acceptedPath: "src/main.js",
        timestamp: 7,
      },
    ],
    "self",
  );
});

test("walk: importing accepter takes the change", () => {
  const boundaries: HmrBoundaries = {
    "src/main.js": { self: false, deps: ["src/dep.js"] },
  };
  equal(
    hmrWalk("src/dep.js", 9, boundaries),
    [
      {
        type: "js-update",
        path: "src/dep.js",
        acceptedPath: "src/main.js",
        timestamp: 9,
      },
    ],
    "dep",
  );
});

test("walk: unaccepted change reloads", () => {
  const boundaries: HmrBoundaries = {
    "src/main.js": { self: false, deps: [] },
  };
  equal(
    hmrWalk("src/dep.js", 3, boundaries),
    [{ type: "full-reload", path: "src/dep.js" }],
    "reload",
  );
});

test("walk: missing table reloads rather than guessing", () => {
  equal(
    hmrWalk("src/main.js", 3, undefined),
    [{ type: "full-reload", path: "src/main.js" }],
    "no-table",
  );
});

test("two consecutive failures escalate to reload", () => {
  equal(hmrShouldReload(0), false, "zero");
  equal(hmrShouldReload(1), false, "one");
  equal(hmrShouldReload(2), true, "two");
});

test("mapped compiled literal sniffs to a self boundary", () => {
  // `bundleWorkspace` maps the hot-rewritten accessor back to the literal
  // with an exact `split().join()` before scanning; the scanner sees the
  // mapped shape below (the one-line mapping itself is proven by the
  // browser HMR suite, not here).
  const compiled = `const import_meta_hot = globalThis.__ventHot.hotFor("src/App.vue");\nimport_meta_hot.accept((fresh) => {});\n`;
  const mapped = compiled
    .split("import_meta_hot.accept(")
    .join("import.meta.hot.accept(");
  const found = detectHmrBoundaries({ "src/App.vue": mapped });
  equalBoundaries(found, { "src/App.vue": { self: true, deps: [] } }, "sfc");
});
