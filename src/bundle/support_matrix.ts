// packages/vent/src/bundle/support_matrix.ts — the enforced support matrix.
//
// One row per substrate capability: `supported` rows name the exact
// browser test proving them; `refused` rows name the DiagnosticCode the
// boundary emits; `unsupported` rows name no proof because the capability
// does not exist (workers, SSR, state-preserving HMR). Adding a shim,
// a builtin, or a native entry without a matrix row fails the suite.
// `support_matrix.test.ts` enforces every row against the runtime contract.

export type SupportStatus = "supported" | "refused" | "unsupported";

export interface SupportRow {
  readonly feature: string;
  readonly status: SupportStatus;
  readonly proof: string;
}

export { SUPPORT_MATRIX } from "./support_matrix_rows.ts";
export type {
  PackageClassRule,
  VentRuntimeGuide,
} from "./support_matrix_guide.ts";
export { VENT_RUNTIME_GUIDE } from "./support_matrix_guide.ts";
