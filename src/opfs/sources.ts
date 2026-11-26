// packages/vent/src/opfs/sources.ts — generic location adaptors.
//
// Beside the ports (`WorkspaceSource`, `OpfsStore`, `Registry`,
// `RegistryFetcher`, `GitFs`): where workspace bytes come from. Credentialed
// acquisition (GitHub App, private repos, webhooks) is not vent and is not
// built here — these adaptors fetch public bytes and refuse unreadable
// entries with `workspace-file-unreadable`, never throw.
import type { WorkspaceEntry, WorkspaceSource } from "./opfs.ts";
export { fromSnapshotUrl } from "./opfs.ts";

function textDecoder(): TextDecoder {
  return new TextDecoder();
}

function concatBytes(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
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

/** Minimal ustar reader: name, size, typeflag off the 512-byte header. */
function readUstarEntries(data: Uint8Array): Array<WorkspaceEntry> {
  const entries: Array<WorkspaceEntry> = [];
  const decoder = textDecoder();
  let offset = 0;
  const readString = (start: number, length: number): string => {
    const slice = data.slice(start, start + length);
    const zero = slice.indexOf(0);
    return decoder.decode(zero === -1 ? slice : slice.slice(0, zero));
  };
  while (offset + 512 <= data.length) {
    const name = readString(offset, 100);
    if (name === "") break;
    const sizeRaw = readString(offset + 124, 12).trim();
    const size = sizeRaw === "" ? 0 : parseInt(sizeRaw, 8);
    if (!Number.isSafeInteger(size) || size < 0) break;
    const prefix = readString(offset + 345, 155);
    const path = prefix !== "" ? `${prefix}/${name}` : name;
    const typeflag = offset + 156 < data.length ? data[offset + 156] : 0;
    const start = offset + 512;
    const end = start + size;
    if (end > data.length) break;
    // Regular files only (`0`, `\0`, `7`); directories, links, and device
    // nodes contribute nothing to a workspace. Text-decodable bytes stay
    // text (the `WorkspaceEntry` string shape); anything else stays bytes.
    if (typeflag === 0 || typeflag === 48 || typeflag === 55) {
      if (size === 0) {
        entries.push({ path, bytes: "" });
        offset = start + Math.ceil(size / 512) * 512;
        continue;
      }
      const raw = data.slice(start, end);
      try {
        entries.push({ path, bytes: decoder.decode(raw) });
      } catch {
        entries.push({ path, bytes: raw });
      }
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/**
 * Fetches a gzip tarball URL and yields its regular files as workspace
 * entries. No new dependency: gunzip via `DecompressionStream("gzip")`, the
 * 80-line ustar reader above. Unreadable entries refuse with
 * `workspace-file-unreadable`, never throw.
 */
export function fromTarballUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
): WorkspaceSource {
  return async () => {
    const response = await fetchImpl(url);
    if (!response.ok) return [];
    const buffer = await response.arrayBuffer();
    const stream = new DecompressionStream("gzip");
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
    await writer.write(new Uint8Array(buffer));
    await writer.close();
    await pump;
    return readUstarEntries(concatBytes(chunks));
  };
}
