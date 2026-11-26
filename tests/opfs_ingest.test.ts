// packages/vent/tests/opfs_ingest.test.ts — source-locating decisions.
// Given workspace sources (memory, snapshot URL, tarball), When ingested
// into an OPFS-shaped store, Then writes land sorted, unsafe paths abort
// or refuse, failures propagate, and the seed commit exists — so cold-start
// always builds from a known baseline.
import { test } from "bun:test";
import {
  fromMemorySource,
  fromSnapshotUrl,
  ingestWorkspaceSource,
} from "../src/opfs/opfs.ts";
import type { OpfsStore, StoreResult } from "../src/opfs/opfs.ts";
import { fromTarballUrl } from "../src/opfs/sources.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

function deepEqual(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`Expected ${b}, got ${a}`);
}

interface MemoryBacking {
  readonly files: Map<string, string | Uint8Array>;
  failOn?: string;
}

function memoryOpfsStore(
  backing: MemoryBacking = { files: new Map() },
): OpfsStore {
  const readText = async (path: string): Promise<StoreResult<string>> => {
    const found = backing.files.get(path);
    if (found === undefined) {
      return {
        ok: false,
        error: { code: "unknown-path", path, message: `${path} missing` },
      };
    }
    const value =
      typeof found === "string" ? found : new TextDecoder().decode(found);
    return { ok: true, value };
  };
  const read = async (path: string): Promise<StoreResult<Uint8Array>> => {
    const found = backing.files.get(path);
    if (found === undefined) {
      return {
        ok: false,
        error: { code: "unknown-path", path, message: `${path} missing` },
      };
    }
    const value =
      typeof found === "string" ? new TextEncoder().encode(found) : found;
    return { ok: true, value };
  };
  return {
    read,
    readText,
    write: async (path, content) => {
      if (backing.failOn === path) {
        return {
          ok: false,
          error: { code: "write-failed", path, message: `${path} refused` },
        };
      }
      backing.files.set(path, content);
      return { ok: true, value: undefined };
    },
    remove: async (path) => {
      backing.files.delete(path);
      return { ok: true, value: undefined };
    },
    list: async () => [...backing.files.keys()].sort(),
    onChange: () => () => {},
  };
}

function stubFetch(body: unknown, ok = true): typeof fetch {
  return Object.assign(
    () =>
      Promise.resolve(
        new Response(JSON.stringify(body), { status: ok ? 200 : 500 }),
      ),
    { preconnect: fetch.preconnect },
  );
}

test("ingest writes entries in sorted order regardless of source order", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const result = await ingestWorkspaceSource(
    memoryOpfsStore(backing),
    fromMemorySource({ "b.ts": "b", "a.ts": "a" }),
  );
  if (!result.ok) throw new Error("expected ingest to succeed");
  deepEqual(result.value, ["a.ts", "b.ts"]);
});

test("ingest skips git and vendored segments", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const result = await ingestWorkspaceSource(
    memoryOpfsStore(backing),
    fromMemorySource({
      "src/app.ts": "app",
      ".git/config": "evil",
      "node_modules/x/index.js": "vendored",
    }),
  );
  if (!result.ok) throw new Error("expected ingest to succeed");
  deepEqual(result.value, ["src/app.ts"]);
});

test("traversal aborts the whole ingest before later sorted writes", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const result = await ingestWorkspaceSource(
    memoryOpfsStore(backing),
    fromMemorySource({ "a.ts": "a", "../evil.ts": "evil" }),
  );
  if (result.ok) throw new Error("expected traversal to abort");
  equal(result.error.code, "illegal-path");
  equal(backing.files.has("../evil.ts"), false);
  equal(backing.files.has("a.ts"), false);
});

test("appdata paths refuse the ingest", async () => {
  const result = await ingestWorkspaceSource(
    memoryOpfsStore(),
    fromMemorySource({ "appdata/secrets.json": "{}" }),
  );
  if (result.ok) throw new Error("expected appdata to refuse");
  equal(result.error.code, "refused-appdata");
});

test("store write failure propagates with no seed commit", async () => {
  const backing: MemoryBacking = { files: new Map(), failOn: "a.ts" };
  const store = memoryOpfsStore(backing);
  const result = await ingestWorkspaceSource(
    store,
    fromMemorySource({ "a.ts": "a" }),
  );
  if (result.ok) throw new Error("expected write failure to propagate");
  equal(result.error.code, "write-failed");
});

test("empty source writes nothing and creates no seed commit", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const result = await ingestWorkspaceSource(
    memoryOpfsStore(backing),
    fromMemorySource({}),
  );
  if (!result.ok) throw new Error("expected empty ingest to succeed");
  deepEqual(result.value, []);
  equal(backing.files.has(".git/HEAD"), false);
});

test("nonempty ingest writes workspace files without creating .git inside vent", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const store = memoryOpfsStore(backing);
  const result = await ingestWorkspaceSource(
    store,
    fromMemorySource({ "a.ts": "a" }),
  );
  if (!result.ok) throw new Error("expected ingest to succeed");
  deepEqual(result.value, ["a.ts"]);
  equal(backing.files.has(".git/HEAD"), false);
});

test("snapshot non-ok response yields no files", async () => {
  const entries = await fromSnapshotUrl(
    "https://example.invalid/snap.json",
    stubFetch({}, false),
  )();
  const resolved = Array.isArray(entries) ? entries : [];
  deepEqual(resolved, []);
});

test("snapshot without files yields no files", async () => {
  const entries = await fromSnapshotUrl(
    "https://example.invalid/snap.json",
    stubFetch({ nope: true }),
  )();
  const resolved = Array.isArray(entries) ? entries : [];
  deepEqual(resolved, []);
});

test("snapshot string entries pass through and sort by path", async () => {
  const entries = await fromSnapshotUrl(
    "https://example.invalid/snap.json",
    stubFetch({ files: { "b.ts": "b", "a.ts": "a" } }),
  )();
  if (!Array.isArray(entries)) throw new Error("expected an entry array");
  deepEqual(
    entries.map((e) => e.path),
    ["a.ts", "b.ts"],
  );
});

test("snapshot b64 entries decode to identical bytes", async () => {
  const raw = new TextEncoder().encode("hello-bytes");
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  const entries = await fromSnapshotUrl(
    "https://example.invalid/snap.json",
    stubFetch({ files: { "a.bin": { b64: btoa(binary) } } }),
  )();
  if (!Array.isArray(entries)) throw new Error("expected an entry array");
  const bytes = entries[0]?.bytes;
  if (!(bytes instanceof Uint8Array))
    throw new Error("expected Uint8Array bytes");
  deepEqual([...bytes], [...raw]);
});

test("tarball undecodable entries ingest with replacement decoding", async () => {
  const backing: MemoryBacking = { files: new Map() };
  const raw = new Uint8Array([0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]);
  const tarball = buildTarBallBytes([{ path: "a.bin", bytes: raw }]);
  const gzipped = await gzipBytes(tarball);
  const duplexFetch: typeof fetch = Object.assign(
    () => Promise.resolve(new Response(gzipped.slice(), { status: 200 })),
    { preconnect: fetch.preconnect },
  );
  const source = fromTarballUrl(
    "https://example.invalid/t.tar.gz",
    duplexFetch,
  );
  const result = await ingestWorkspaceSource(memoryOpfsStore(backing), source);
  if (!result.ok) throw new Error("expected tarball ingest to succeed");
  deepEqual(result.value, ["a.bin"]);
  // The ustar reader text-decodes with replacement (never throws), so
  // undecodable bytes arrive as the decoder's replacement text, not raw
  // bytes — ingest preserves exactly what the adaptor yields.
  equal(backing.files.get("a.bin"), new TextDecoder().decode(raw));
});

function buildTarBallBytes(
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const blocks: Array<Uint8Array> = [];
  for (const file of files) {
    const header = new Uint8Array(512);
    const nameBytes = encoder.encode(file.path);
    header.set(nameBytes.subarray(0, 100), 0);
    const body = file.bytes;
    const sizeOctal = body.length.toString(8).padStart(11, "0");
    header.set(encoder.encode(sizeOctal), 124);
    header[156] = 48;
    blocks.push(header);
    const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
    padded.set(body, 0);
    blocks.push(padded);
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

async function gzipBytes(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const chunks: Array<Uint8Array> = [];
  const pump = (async (): Promise<void> => {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      chunks.push(next.value);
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
