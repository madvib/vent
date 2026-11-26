// packages/vent/src/mod.ts — @jibe.run/vent public surface.
export type {
  OpfsStore,
  StoreFailure,
  StoreFailureCode,
  StoreResult,
  VfsEvent,
  WorkspaceEntry,
  WorkspaceSource,
} from "./opfs/opfs.ts";
export {
  createOpfsStore,
  fromMemorySource,
  fromSnapshotUrl,
  ingestWorkspaceSource,
  isWorkspaceSourcePath,
  projectRoot,
} from "./opfs/opfs.ts";
export { fromTarballUrl } from "./opfs/sources.ts";
export type {
  BundleEngine,
  BundlerMode,
  BundleWorkspaceInput,
  BundleWorkspaceOutput,
  ProbePackageInput,
  ResolvedEngine,
} from "./bundle/bundle.ts";
export {
  bundleWorkspace,
  isBundlerLoaded,
  loadVentConfig,
  loadViteConfigPlugins,
  probePackageCompatibility,
  resolveEngine,
  workspaceNeedsBundler,
} from "./bundle/bundle.ts";
export {
  ASSET_MIME,
  ASSET_STUB_RE,
  assetDataUrl,
  assetStub,
  base64Encode,
  isAssetStubPath,
  isModulePath,
} from "./bundle/assets.ts";
export {
  probePackageSpec,
  probeWorkspaceCompatibility,
} from "./bundle/probe.ts";
export type { WorkspaceProbeResult } from "./bundle/probe.ts";
export type { BundleEnv } from "./bundle/env_plugin.ts";
export { createEnvPlugin } from "./bundle/env_plugin.ts";
export type {
  CompatSeam,
  CompatSeamKind,
  Diagnostic,
  DiagnosticCode,
  DiagnosticFix,
  PackageCompatStatus,
  PackageProbeResult,
  SpecVerdict,
} from "./bundle/compatibility.ts";
export {
  COMPAT_SEAM_KINDS,
  DIAGNOSTIC_CODES,
  NATIVE_ONLY_KEYS,
  PACKAGE_COMPAT_STATUSES,
  POLYFILLABLE_KEYS,
  REFUSED_BUILTIN_KEYS,
  classifySpecifier,
} from "./bundle/compatibility.ts";
export {
  VIRTUAL_NODE_FS_ID,
  VIRTUAL_NODE_FS_PROMISES_ID,
  createWorkspaceNodeFs,
  renderVirtualNodeFsModule,
  renderVirtualNodeFsPromisesModule,
  resolveVirtualNodeFs,
} from "./bundle/node_vfs.ts";
export type { WorkspaceNodeFs } from "./bundle/node_vfs.ts";
export type {
  PackageClassRule,
  SupportRow,
  SupportStatus,
  VentRuntimeGuide,
} from "./bundle/support_matrix.ts";
export { SUPPORT_MATRIX, VENT_RUNTIME_GUIDE } from "./bundle/support_matrix.ts";
export type { VitePluginLike } from "./bundle/vite_compat.ts";
export { prepareVitePlugins } from "./bundle/vite_compat.ts";
export type {
  VentConfig,
  WorkspaceAnalyzer,
  WorkspaceAnalyzerContext,
} from "./bundle/vent_config.ts";
export { defineVentConfig, normalizeVentConfig } from "./bundle/vent_config.ts";
export type {
  TestCaseResult,
  TestFileReport,
  TestRunOutcome,
} from "./agent/test_runner.ts";
export { runWorkspaceTests } from "./agent/test_runner.ts";
export type {
  VentContractClient,
  VentRouter,
  VentRouterContext,
} from "./contract/router.ts";
export {
  createVentContractClient,
  createVentRouter,
  ventRouter,
} from "./contract/router.ts";
export { ventContract, ventInputSchemas } from "./contract/contract.ts";
export type { VentContract, VentProcedureName } from "./contract/contract.ts";
export * from "./resolve/mod.ts";
