import type { SupportRow } from "./support_matrix.ts";
import { SUPPORT_MATRIX_A } from "./support_matrix_rows_a.ts";
import { SUPPORT_MATRIX_B } from "./support_matrix_rows_b.ts";

export const SUPPORT_MATRIX: ReadonlyArray<SupportRow> = [
  ...SUPPORT_MATRIX_A,
  ...SUPPORT_MATRIX_B,
];
