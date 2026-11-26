// packages/vent/src/bundle/node_process.ts — the local `process` shim.
//
// `process`/`node:process` is Tier-2 (env sniffing + timers), but esm.sh's
// `/node/process.mjs` build imports `/node/tty.mjs`, which has no browser
// meaning and refuses. Serving esm.sh's build would refuse every package
// that sniffs `process.env` (linkifyjs, debug, half of npm), so vent serves
// this inert shim instead: env/versions/argv/nextTick plus stdio handles
// with inert fds. Both bundler engines serve it; the resolver never pins
// `process` (polyfill verdicts skip install).
export const NODE_PROCESS_URL = "vent://node/process";

export function renderNodeProcessShim(
  mode: "development" | "production",
): string {
  return `export const env = { NODE_ENV: "${mode === "production" ? "production" : "development"}" };
export const platform = "browser";
export const cwd = () => "/";
export const versions = { node: "22.0.0" };
export const argv = [];
export const nextTick = (fn, ...args) => { queueMicrotask(() => fn(...args)); };
// debug's node build reads process.stderr.fd at namespace creation;
// stdio handles exist with inert fds (no TTY, no writes).
export const stdin = { fd: 0 };
export const stdout = { fd: 1, write: () => true };
export const stderr = { fd: 2, write: () => true };
export default { env, platform, cwd, versions, argv, nextTick, stdin, stdout, stderr };
`;
}
