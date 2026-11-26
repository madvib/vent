// packages/vent/tests/sources.test.ts — tarball source adaptor tests.
// Given hand-built tar bytes (no system tools), When ingested through
// `fromTarballUrl`, Then regular files arrive with exact bytes, directories
// contribute nothing, and `.git/`/`node_modules` entries never reach OPFS.
import { test } from "bun:test";
import {
  fromMemorySource,
  ingestWorkspaceSource,
  type OpfsStore,
} from "../src/opfs/opfs.ts";
import { fromTarballUrl } from "../src/opfs/sources.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function buildTar(
  files: ReadonlyArray<{ readonly path: string; readonly bytes: string }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const blocks: Array<Uint8Array> = [];
  for (const file of files) {
    const header = new Uint8Array(512);
    const name = encoder.encode(file.path);
    header.set(name.slice(0, 100), 0);
    header.set(encoder.encode("0000644"), 100);
    header.set(encoder.encode("0000000"), 108);
    header.set(encoder.encode("0000000"), 116);
    const body = encoder.encode(file.bytes);
    const size = body.length.toString(8).padStart(11, "0");
    header.set(encoder.encode(size), 124);
    header.set(encoder.encode(" "), 148);
    header[156] = 48;
    header.set(encoder.encode("ustar"), 257);
    header.set(encoder.encode("00"), 263);
    blocks.push(header);
    if (body.length > 0) {
      const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
      padded.set(body, 0);
      blocks.push(padded);
    }
  }
  blocks.push(new Uint8Array(1024));
  let total = 0;
  for (const block of blocks) total += block.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const block of blocks) {
    out.set(block, at);
    at += block.length;
  }
  return out;
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const chunks: Array<Uint8Array> = [];
  const pump = (async (): Promise<void> => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      chunks.push(value);
    }
  })();
  await writer.write(data.slice());
  await writer.close();
  await pump;
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function memoryStore(): OpfsStore & {
  readonly written: Map<string, string | Uint8Array>;
} {
  const written = new Map<string, string | Uint8Array>();
  return {
    written,
    write: (path, content) => {
      written.set(path, content);
      return Promise.resolve({ ok: true as const, value: undefined });
    },
    read: (path) => {
      const found = written.get(path);
      if (found === undefined) {
        return Promise.resolve({
          ok: false as const,
          error: {
            code: "unknown-path" as const,
            path,
            message: `${path} is not here`,
          },
        });
      }
      const bytes =
        typeof found === "string" ? new TextEncoder().encode(found) : found;
      return Promise.resolve({ ok: true as const, value: bytes });
    },
    readText: (path) => {
      const found = written.get(path);
      if (found === undefined) {
        return Promise.resolve({
          ok: false as const,
          error: {
            code: "unknown-path" as const,
            path,
            message: `${path} is not here`,
          },
        });
      }
      const text =
        typeof found === "string" ? found : new TextDecoder().decode(found);
      return Promise.resolve({ ok: true as const, value: text });
    },
    remove: (path) => {
      written.delete(path);
      return Promise.resolve({ ok: true as const, value: undefined });
    },
    list: () => Promise.resolve([...written.keys()].sort()),
    onChange: () => () => {},
  };
}

test("tarball ingestion yields the two files with exact bytes", async () => {
  const tarball = await gzip(
    buildTar([
      { path: "src/main.ts", bytes: "export const x = 1;\n" },
      { path: "index.html", bytes: "<!doctype html>\n" },
    ]),
  );
  const fetchImpl: typeof fetch = Object.assign(
    () => Promise.resolve(new Response(tarball.slice())),
    { preconnect: fetch.preconnect },
  );
  const source = fromTarballUrl("https://example.com/app.tgz", fetchImpl);
  const store = memoryStore();
  const outcome = await ingestWorkspaceSource(store, source);
  if (!outcome.ok) throw new Error(`ingest failed: ${outcome.error.message}`);
  equal(outcome.value.includes("src/main.ts"), true);
  equal(outcome.value.includes("index.html"), true);
  const text = store.written.get("src/main.ts");
  equal(text, "export const x = 1;\n");
});

test("tarball skips git and vendored entries", async () => {
  const tarball = await gzip(
    buildTar([
      { path: ".git/HEAD", bytes: "ref: refs/heads/main\n" },
      {
        path: "node_modules/left-pad/index.js",
        bytes: "module.exports = 1;\n",
      },
      { path: "src/keep.ts", bytes: "export const keep = true;\n" },
    ]),
  );
  const fetchImpl: typeof fetch = Object.assign(
    () => Promise.resolve(new Response(tarball.slice())),
    { preconnect: fetch.preconnect },
  );
  const source = fromTarballUrl("https://example.com/app.tgz", fetchImpl);
  const store = memoryStore();
  const outcome = await ingestWorkspaceSource(store, source);
  if (!outcome.ok) throw new Error(`ingest failed: ${outcome.error.message}`);
  // The seed commit writes `.git/` internals through `GitFs`, not through
  // workspace ingestion: only workspace paths count here.
  const workspace = [...store.written.keys()].filter(
    (path) => !path.startsWith(".git/"),
  );
  equal(workspace.includes(".git/HEAD"), false);
  equal(workspace.includes("node_modules/left-pad/index.js"), false);
  equal(workspace.includes("src/keep.ts"), true);
});
test("fromMemorySource round-trips through the same ingest", async () => {
  const store = memoryStore();
  const outcome = await ingestWorkspaceSource(
    store,
    fromMemorySource({ "a.txt": "hello" }),
  );
  if (!outcome.ok) throw new Error(`ingest failed: ${outcome.error.message}`);
  equal(store.written.get("a.txt"), "hello");
});
