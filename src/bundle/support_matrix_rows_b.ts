import type { SupportRow } from "./support_matrix.ts";

export const SUPPORT_MATRIX_B: ReadonlyArray<SupportRow> = [
  {
    feature: "node:child_process refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:net refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:tls refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:http2 refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:worker_threads refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:cluster refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:dgram refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:v8 refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:os refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:crypto refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:vm refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:http refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:https refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:zlib refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:stream refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:timers refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:perf_hooks refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:readline refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:repl refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "node:tty refused",
    status: "refused",
    proof: "unsupported-node-builtin",
  },
  {
    feature: "sharp refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "better-sqlite3 refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "bcrypt refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "@parcel/watcher refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "lightningcss refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "fsevents refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "electron native addon",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: ".node binary refused",
    status: "refused",
    proof: "unsupported-native-addon",
  },
  {
    feature: "web workers",
    status: "supported",
    proof: "tests/browser/dev-server.test.ts",
  },
  { feature: "SSR render path", status: "unsupported", proof: "documented" },
  {
    feature: "state-preserving HMR",
    status: "unsupported",
    proof: "documented",
  },
  {
    feature: "package-manager search UI",
    status: "unsupported",
    proof: "documented",
  },
  {
    feature: "empty-directory mkdir",
    status: "unsupported",
    proof: "documented",
  },
  {
    feature: "wide fan-in bundle (300-module index)",
    status: "unsupported",
    proof: "documented",
  },
  {
    feature: "stalled bundle fails loud with bundle-error",
    status: "supported",
    proof: "tests/browser/bundler-fanin.test.ts",
  },
  {
    feature: "fallback linker emits reference-linked module graph",
    status: "supported",
    proof: "packages/vent/tests/single_thread.test.ts",
  },
  {
    feature: "explicit lite engine renders on any page",
    status: "supported",
    proof: "tests/browser/engine-choice.test.ts",
  },
  {
    feature: "explicit rolldown without isolation refuses",
    status: "refused",
    proof: "bundle-error",
  },
  {
    feature: "lite refuses resolveId/load hooks by name",
    status: "refused",
    proof: "unsupported-server-plugin",
  },
  {
    feature: "resolved engine is observable",
    status: "supported",
    proof: "tests/browser/engine-choice.test.ts",
  },
];
