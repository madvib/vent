// packages/vent/src/bundle/hmr.ts — HMR boundary detection + update walk.
//
// Ported from the archive (`archive/vent`: `detectHmrBoundaries` in
// `packages/bundler/engine-rolldown.ts`, `hmrWalk` in
// `packages/core/wiring/hmr.ts`). Pure, zero imports beyond types: the host
// sniffs literal `import.meta.hot.accept(` per file over pre-bundle source
// text, and the update client walks the resulting table per changed path.
// Only the exact literal registers (Vite-compatible: dynamic/aliased calls
// are invisible, not a gap). Raw dep specifiers resolve to workspace paths;
// unresolvable deps drop the dep but keep the boundary. Detection never
// throws the build: malformed input yields fewer boundaries.

/** Host-detected accept boundary (self + resolved workspace dep paths). */
export interface HmrBoundary {
  readonly self: boolean;
  readonly deps: ReadonlyArray<string>;
}

/** Per-file HMR boundary map carried through engines untouched. */
export type HmrBoundaries = Record<string, HmrBoundary>;

type HmrCall = { kind: "self" } | { kind: "deps"; raws: Array<string> };

const HMR_ACCEPT = "import.meta.hot.accept(";

function isHmrSpace(c: string): boolean {
  return (
    c === " " ||
    c === "\t" ||
    c === "\n" ||
    c === "\r" ||
    c === "\f" ||
    c === "\v"
  );
}

function isHmrIdentChar(c: string): boolean {
  return (
    c === "_" ||
    c === "$" ||
    (c >= "a" && c <= "z") ||
    (c >= "A" && c <= "Z") ||
    (c >= "0" && c <= "9")
  );
}

function skipHmrSpace(code: string, i: number): number {
  let j = i;
  while (j < code.length && isHmrSpace(code[j] ?? "")) j += 1;
  return j;
}

function skipHmrQuoted(code: string, i: number): number {
  const quote = code[i] ?? "";
  if (quote !== "'" && quote !== '"') return -1;
  let j = i + 1;
  while (j < code.length) {
    const c = code[j] ?? "";
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === quote) return j + 1;
    if (c === "\n" || c === "\r") return -1;
    j += 1;
  }
  return -1;
}

function skipHmrTemplate(code: string, i: number): number {
  let j = i + 1;
  while (j < code.length) {
    const c = code[j] ?? "";
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") return j + 1;
    if (c === "$" && code[j + 1] === "{") {
      let depth = 1;
      j += 2;
      while (j < code.length && depth > 0) {
        const d = code[j] ?? "";
        if (d === "'" || d === '"') {
          const end = skipHmrQuoted(code, j);
          if (end === -1) return -1;
          j = end;
          continue;
        }
        if (d === "`") {
          const end = skipHmrTemplate(code, j);
          if (end === -1) return -1;
          j = end;
          continue;
        }
        if (d === "{") depth += 1;
        if (d === "}") depth -= 1;
        j += 1;
      }
      continue;
    }
    j += 1;
  }
  return -1;
}

function unescapeHmrString(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const c = raw[i] ?? "";
    if (c === "\\" && i + 1 < raw.length) {
      const n = raw[i + 1] ?? "";
      if (n === "n") out += "\n";
      else if (n === "t") out += "\t";
      else if (n === "r") out += "\r";
      else out += n;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function parseHmrFirstArg(
  code: string,
  i: number,
): { call: HmrCall; next: number } | undefined {
  const j = skipHmrSpace(code, i);
  const c = code[j] ?? "";
  if (c === ")") return { call: { kind: "self" }, next: j + 1 };
  if (c === "'" || c === '"') {
    const end = skipHmrQuoted(code, j);
    if (end === -1) return undefined;
    return {
      call: {
        kind: "deps",
        raws: [unescapeHmrString(code.slice(j + 1, end - 1))],
      },
      next: end,
    };
  }
  if (c === "[") {
    const raws: Array<string> = [];
    let k = skipHmrSpace(code, j + 1);
    while (k < code.length) {
      if ((code[k] ?? "") === "]")
        return { call: { kind: "deps", raws }, next: k + 1 };
      const end = skipHmrQuoted(code, k);
      if (end === -1) return undefined;
      raws.push(unescapeHmrString(code.slice(k + 1, end - 1)));
      k = skipHmrSpace(code, end);
      const sep = code[k] ?? "";
      if (sep === "]") return { call: { kind: "deps", raws }, next: k + 1 };
      if (sep !== ",") return undefined;
      k = skipHmrSpace(code, k + 1);
    }
    return undefined;
  }
  if (c === "") return undefined;
  return { call: { kind: "self" }, next: j };
}

function scanHmrAccepts(code: string): Array<HmrCall> {
  const out: Array<HmrCall> = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i] ?? "";
    if (c === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/"))
        i += 1;
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = skipHmrQuoted(code, i);
      i = end === -1 ? code.length : end;
      continue;
    }
    if (c === "`") {
      const end = skipHmrTemplate(code, i);
      i = end === -1 ? code.length : end;
      continue;
    }
    if (code.startsWith(HMR_ACCEPT, i) && !isHmrIdentChar(code[i - 1] ?? "")) {
      const parsed = parseHmrFirstArg(code, i + HMR_ACCEPT.length);
      if (parsed === undefined) {
        i += 1;
        continue;
      }
      out.push(parsed.call);
      i = parsed.next;
      continue;
    }
    i += 1;
  }
  return out;
}

function joinHmrRelative(fromPath: string, rel: string): string | undefined {
  const base = fromPath.split("/").slice(0, -1);
  for (const part of rel.split("/")) {
    if (part === "." || part === "") continue;
    else if (part === "..") {
      if (base.length === 0) return undefined;
      base.pop();
    } else base.push(part);
  }
  return base.join("/");
}

function resolveHmrDep(
  fromPath: string,
  raw: string,
  files: Readonly<Record<string, string>>,
): string | undefined {
  const cut = raw.search(/[?#]/);
  const rel = cut === -1 ? raw : raw.slice(0, cut);
  if (!rel.startsWith(".")) return undefined;
  const joined = joinHmrRelative(fromPath, rel);
  if (joined === undefined) return undefined;
  for (const cand of [
    joined,
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.js`,
    `${joined}.jsx`,
    `${joined}.mjs`,
  ]) {
    if (Object.hasOwn(files, cand)) return cand;
  }
  return undefined;
}

/**
 * Sniffs literal `import.meta.hot.accept(` per file: bare `accept()` or a
 * callback first arg is a self boundary; a string/array first arg resolves
 * each raw specifier to a workspace path. Unresolvable deps drop, malformed
 * input yields fewer boundaries — never a throw.
 */
export function detectHmrBoundaries(
  files: Readonly<Record<string, string>>,
): HmrBoundaries {
  const out: HmrBoundaries = {};
  for (const id of Object.keys(files).sort()) {
    const text = files[id] ?? "";
    const calls = scanHmrAccepts(text);
    if (calls.length === 0) continue;
    let self = false;
    const deps: Array<string> = [];
    for (const call of calls) {
      if (call.kind === "self") {
        self = true;
        continue;
      }
      for (const raw of call.raws) {
        const resolved = resolveHmrDep(id, raw, files);
        if (resolved !== undefined && !deps.includes(resolved))
          deps.push(resolved);
      }
    }
    out[id] = { self, deps };
  }
  return out;
}

/** A hot update for one accepted path, or a full remount. */
export type HmrUpdate =
  | {
      readonly type: "js-update";
      readonly path: string;
      readonly acceptedPath: string;
      readonly timestamp: number;
    }
  | { readonly type: "full-reload"; readonly path: string };

/**
 * The boundary walk: one changed path becomes the updates that answer it.
 * A module that accepts itself takes the change itself; a module that
 * imports the changed one takes it instead; nothing accepts it, so the page
 * reloads. Pure: the same table and path always give the same answer, and a
 * realm with no table falls back to a full reload rather than guessing.
 */
export function hmrWalk(
  changedPath: string,
  timestamp: number,
  boundaries: HmrBoundaries | undefined,
): ReadonlyArray<HmrUpdate> {
  if (boundaries === undefined)
    return [{ type: "full-reload", path: changedPath }];
  const self = boundaries[changedPath];
  if (self !== undefined && self.self === true) {
    return [
      {
        type: "js-update",
        path: changedPath,
        acceptedPath: changedPath,
        timestamp,
      },
    ];
  }
  const out: Array<HmrUpdate> = [];
  for (const [importer, boundary] of Object.entries(boundaries)) {
    if (boundary.deps.includes(changedPath)) {
      out.push({
        type: "js-update",
        path: changedPath,
        acceptedPath: importer,
        timestamp,
      });
    }
  }
  if (out.length > 0) {
    out.sort((a, b) => {
      const ap = a.type === "js-update" ? a.acceptedPath : "";
      const bp = b.type === "js-update" ? b.acceptedPath : "";
      return ap < bp ? -1 : ap > bp ? 1 : 0;
    });
    return out;
  }
  return [{ type: "full-reload", path: changedPath }];
}

/** Two consecutive apply failures escalate to a child reload. */
export function hmrShouldReload(consecutiveFailures: number): boolean {
  return consecutiveFailures >= 2;
}
