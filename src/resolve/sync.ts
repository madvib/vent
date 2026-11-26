import type {
  AddOutcome,
  ConfigProvider,
  Discovery,
  ImportMap,
  LockShape,
  Manifest,
  Pin,
  Providers,
  Registry,
  RegistryPin,
  RemoveOutcome,
  ResolveResult,
  SyncOutcome,
  WorkspaceFiles,
  WorkspaceOutcome,
} from "./mod.ts";
import { resolveFailure } from "./mod.ts";
import { baseName, mentionsUrl, parseSpec, qualifySpecs } from "./spec.ts";
import { declare, declared, declaredRanges, undeclare } from "./manifest.ts";
import {
  baseLock,
  effectiveProviders,
  lockCovers,
  providerFromConfig,
  readLock,
  writeLock,
} from "./lock.ts";
function sortedRecord<T>(
  record: Readonly<Record<string, T>>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mergePins(
  base: Readonly<Record<string, Pin>>,
  fresh: Readonly<Record<string, RegistryPin>>,
): Record<string, Pin> {
  const out: Record<string, Pin> = { ...base };
  for (const [name, pin] of Object.entries(fresh)) {
    out[name] = pin;
  }
  return out;
}

function withResolution(
  lock: LockShape,
  pins: Readonly<Record<string, Pin>>,
  map: ImportMap,
): LockShape {
  return {
    version: lock.version,
    provider: lock.provider,
    conditions: lock.conditions,
    pins: sortedRecord(pins),
    map,
  };
}

function ranged(declaration: Manifest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(declaration.dependencies)) {
    if (range !== "*") out[name] = range;
  }
  return out;
}

export async function roundAcross(
  specs: ReadonlyArray<string>,
  registries: ReadonlyArray<Registry>,
): Promise<Discovery> {
  const pins: Record<string, RegistryPin> = {};
  const imports: Record<string, string> = {};
  const scopes: Record<string, Record<string, string>> = {};
  const conflicted = new Set<string>();
  const errors: Record<string, string> = {};
  let remaining: ReadonlyArray<string> = [...specs];
  for (const registry of registries) {
    const round = await registry.discover(remaining);
    if (!round.ok) {
      remaining = round.error.specs ?? [];
      continue;
    }
    const discovery = round.value;
    for (const name of Object.keys(discovery.pins).sort()) {
      if (conflicted.has(name)) continue;
      const pin = discovery.pins[name];
      if (pin === undefined) continue;
      const kept = pins[name];
      if (kept === undefined) {
        pins[name] = { ...pin, deps: { ...pin.deps } };
      } else if (kept.version !== pin.version) {
        delete pins[name];
        conflicted.add(name);
        for (const key of Object.keys(imports)) {
          if (baseName(key) === name) delete imports[key];
        }
        for (const scope of Object.keys(scopes)) {
          const entries = scopes[scope];
          if (entries === undefined) continue;
          for (const key of Object.keys(entries)) {
            if (baseName(key) === name) delete entries[key];
          }
          if (Object.keys(entries).length === 0) delete scopes[scope];
        }
      }
    }
    for (const key of Object.keys(discovery.map.imports).sort()) {
      if (conflicted.has(baseName(key)) || imports[key] !== undefined) continue;
      const value = discovery.map.imports[key];
      if (value !== undefined) imports[key] = value;
    }
    const roundScopes = discovery.map.scopes;
    if (roundScopes !== undefined) {
      for (const scope of Object.keys(roundScopes).sort()) {
        const entries = roundScopes[scope];
        if (entries === undefined) continue;
        const target = scopes[scope] ?? {};
        scopes[scope] = target;
        for (const key of Object.keys(entries).sort()) {
          if (conflicted.has(baseName(key)) || target[key] !== undefined)
            continue;
          const value = entries[key];
          if (value !== undefined) target[key] = value;
        }
      }
    }
    for (const [spec, reason] of Object.entries(discovery.errors)) {
      if (errors[spec] === undefined) errors[spec] = reason;
    }
    remaining = [...discovery.missing];
  }
  const missing = new Set(remaining);
  for (const name of conflicted) {
    let named = false;
    for (const spec of specs) {
      if (parseSpec(spec).name === name) {
        missing.add(spec);
        named = true;
      }
    }
    if (!named) missing.add(name);
  }
  for (const spec of Array.from(missing)) {
    if (pins[parseSpec(spec).name] !== undefined) missing.delete(spec);
  }
  const scopeKeys = Object.keys(scopes).sort();
  return {
    pins,
    map:
      scopeKeys.length > 0
        ? {
            imports,
            scopes: Object.fromEntries(
              scopeKeys.map((scope) => [scope, scopes[scope] ?? {}]),
            ),
          }
        : { imports },
    missing: [...missing].sort(),
    errors: { ...errors },
  };
}

export async function sync(
  declaration: Manifest,
  lock: LockShape,
  registry: Registry,
): Promise<ResolveResult<SyncOutcome>> {
  const ranges = ranged(declaration);
  const asked = [...qualifySpecs(declared(declaration), ranges)].sort();
  const round = await registry.discover(asked);
  if (!round.ok) {
    return resolveFailure(
      "registry-unreachable",
      round.error.message,
      round.error.specs,
    );
  }
  const pins: Record<string, Pin> = {};
  for (const [name, pin] of Object.entries(round.value.pins)) {
    const range = ranges[name];
    pins[name] = range === undefined ? pin : { ...pin, range };
  }
  return {
    ok: true,
    value: {
      lock: withResolution(lock, pins, round.value.map),
      map: round.value.map,
      missing: [...round.value.missing],
      errors: { ...round.value.errors },
    },
  };
}

export async function add(
  spec: string,
  declaration: Manifest,
  lock: LockShape,
  registry: Registry,
): Promise<ResolveResult<AddOutcome>> {
  const declaredSpec = declare(declaration, spec);
  if (!declaredSpec.ok) return { ok: false, error: declaredSpec.error };
  const declaredManifest = declaredSpec.value;
  const names = declared(declaredManifest);
  const round = await registry.discover(
    [...qualifySpecs(names, ranged(declaredManifest))].sort(),
  );
  if (!round.ok) {
    return resolveFailure(
      "registry-unreachable",
      round.error.message,
      round.error.specs,
    );
  }
  const name = parseSpec(spec).name;
  let pinnedManifest = declaredManifest;
  const version = round.value.pins[name]?.version;
  if (version !== undefined && declaredManifest.dependencies[name] === "*") {
    pinnedManifest = {
      dependencies: { ...declaredManifest.dependencies, [name]: version },
    };
  }
  return {
    ok: true,
    value: {
      manifest: pinnedManifest,
      lock: withResolution(
        lock,
        sortedRecord(mergePins(lock.pins, round.value.pins)),
        round.value.map,
      ),
      missing: [...round.value.missing],
      errors: { ...round.value.errors },
    },
  };
}

export function remove(
  name: string,
  declaration: Manifest,
  lock: LockShape,
): ResolveResult<RemoveOutcome> {
  const undeclared = undeclare(declaration, name);
  if (!undeclared.ok) return { ok: false, error: undeclared.error };
  const undeclaredManifest = undeclared.value;
  const found = new Set<string>();
  const stack: Array<string> = declared(undeclaredManifest);
  while (stack.length > 0) {
    const n = stack.pop();
    if (n === undefined || found.has(n)) continue;
    const pin = lock.pins[n];
    if (pin === undefined) continue;
    found.add(n);
    for (const dep of Object.keys(pin.deps ?? {}).sort()) stack.push(dep);
  }
  const pins: Record<string, Pin> = {};
  for (const [key, pin] of Object.entries(lock.pins)) {
    if (found.has(key)) pins[key] = pin;
  }
  const imports: Record<string, string> = {};
  for (const [key, value] of Object.entries(lock.map.imports)) {
    if (baseName(key) !== name) imports[key] = value;
  }
  let scopes: Record<string, Record<string, string>> | undefined;
  if (lock.map.scopes !== undefined) {
    const outScopes: Record<string, Record<string, string>> = {};
    for (const scope of Object.keys(lock.map.scopes).sort()) {
      if (mentionsUrl(scope, name)) continue;
      const entries = lock.map.scopes[scope];
      if (entries === undefined) continue;
      const kept: Record<string, string> = {};
      for (const [key, value] of Object.entries(entries)) {
        if (baseName(key) !== name) kept[key] = value;
      }
      if (Object.keys(kept).length > 0) outScopes[scope] = kept;
    }
    if (Object.keys(outScopes).length > 0) scopes = outScopes;
  }
  const newMap: ImportMap =
    scopes === undefined ? { imports } : { imports, scopes };
  return {
    ok: true,
    value: {
      manifest: undeclaredManifest,
      lock: withResolution(lock, sortedRecord(pins), newMap),
      pruned: Object.keys(lock.pins)
        .filter((key) => !found.has(key))
        .sort(),
    },
  };
}

function manifestOf(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) out[k] = v;
  return out;
}

async function lockOnHand(
  files: WorkspaceFiles,
): Promise<ResolveResult<{ lock?: LockShape }>> {
  const text = await files.read("lock");
  if (!text.ok) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.value);
  } catch {
    return { ok: true, value: {} };
  }
  const lock = readLock(parsed);
  return { ok: true, value: lock.ok ? { lock: lock.value } : {} };
}

function chained(registries: ReadonlyArray<Registry>): Registry {
  const only = registries[0];
  if (registries.length === 1 && only !== undefined) return only;
  return {
    discover: (specs) =>
      roundAcross(specs, registries).then((discovery) => ({
        ok: true,
        value: discovery,
      })),
  };
}

async function providersOf(
  files: WorkspaceFiles,
  config: ConfigProvider | undefined,
): Promise<ResolveResult<Providers>> {
  if (config !== undefined)
    return { ok: true, value: effectiveProviders(config) };
  const text = await files.read("config");
  const cfg = text.ok ? providerFromConfig(text.value) : "auto";
  return { ok: true, value: effectiveProviders(cfg) };
}

interface WorkspaceState {
  readonly pkg: Record<string, unknown>;
  readonly declaration: Manifest;
  readonly lock: LockShape | undefined;
  readonly providers: Providers;
}

async function readWorkspace(
  files: WorkspaceFiles,
  config: ConfigProvider | undefined,
): Promise<ResolveResult<WorkspaceState>> {
  const manifestText = await files.read("manifest");
  const lockRes = await lockOnHand(files);
  if (!lockRes.ok) return { ok: false, error: lockRes.error };
  const provRes = await providersOf(files, config);
  if (!provRes.ok) return { ok: false, error: provRes.error };
  const pkg = manifestOf(manifestText.ok ? manifestText.value : undefined);
  return {
    ok: true,
    value: {
      pkg,
      declaration: { dependencies: declaredRanges(pkg) },
      lock: lockRes.value.lock,
      providers: provRes.value,
    },
  };
}

export async function syncWorkspace(
  files: WorkspaceFiles,
  registries: ReadonlyArray<Registry>,
  config?: ConfigProvider,
): Promise<ResolveResult<WorkspaceOutcome>> {
  const current = await readWorkspace(files, config);
  if (!current.ok) return { ok: false, error: current.error };
  const { declaration, lock, providers } = current.value;
  if (lock !== undefined && lockCovers(lock, declaration)) {
    return {
      ok: true,
      value: { lock, missing: [], discovered: false, errors: {} },
    };
  }
  const round = await sync(
    declaration,
    lock ?? baseLock(providers),
    chained(registries),
  );
  if (!round.ok) return { ok: false, error: round.error };
  const written = await files.write("lock", writeLock(round.value.lock));
  if (!written.ok)
    return resolveFailure("workspace-file-unreadable", written.error.message);
  return {
    ok: true,
    value: {
      lock: round.value.lock,
      missing: round.value.missing,
      discovered: true,
      errors: { ...round.value.errors },
    },
  };
}

export async function addToWorkspace(
  files: WorkspaceFiles,
  registries: ReadonlyArray<Registry>,
  spec: string,
  config?: ConfigProvider,
): Promise<ResolveResult<WorkspaceOutcome>> {
  const current = await readWorkspace(files, config);
  if (!current.ok) return { ok: false, error: current.error };
  const { pkg, declaration, lock, providers } = current.value;
  const round = await add(
    spec,
    declaration,
    lock ?? baseLock(providers),
    chained(registries),
  );
  if (!round.ok) return { ok: false, error: round.error };
  const dependencies: Record<string, string> = {};
  for (const [name, range] of Object.entries(
    round.value.manifest.dependencies,
  ).sort()) {
    dependencies[name] = range;
  }
  const declaredManifestWrite = await files.write(
    "manifest",
    JSON.stringify({ ...pkg, dependencies }, undefined, 2),
  );
  if (!declaredManifestWrite.ok)
    return resolveFailure(
      "workspace-file-unreadable",
      declaredManifestWrite.error.message,
    );
  const written = await files.write("lock", writeLock(round.value.lock));
  if (!written.ok)
    return resolveFailure("workspace-file-unreadable", written.error.message);
  return {
    ok: true,
    value: {
      lock: round.value.lock,
      missing: round.value.missing,
      discovered: true,
      errors: { ...round.value.errors },
    },
  };
}
