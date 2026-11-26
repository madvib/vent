import type {
  ConfigProvider,
  ImportMap,
  LockShape,
  Manifest,
  Pin,
  Provider,
  Providers,
  RegistryPin,
  ResolveResult,
} from "./mod.ts";
import { resolveFailure } from "./mod.ts";
import { baseName } from "./spec.ts";

export const AUTO_ORDER: ReadonlyArray<Provider> = [
  { kind: "jspm.io" },
  { kind: "esm.sh" },
];

export function effectiveProviders(
  config: ConfigProvider | undefined,
): Providers {
  return config === undefined || config === "auto" ? AUTO_ORDER : [config];
}

export function providerFromConfig(text: string | undefined): ConfigProvider {
  if (text === undefined) return "auto";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "auto";
  }
  if (!isPlainObject(parsed)) return "auto";
  const named: unknown = parsed["provider"];
  if (!isPlainObject(named)) return "auto";
  const kind: unknown = named["kind"];
  if (kind === "esm.sh") return { kind: "esm.sh" };
  if (kind === "jspm.io") return { kind: "jspm.io" };
  return "auto";
}

export function baseLock(providers: Providers): LockShape {
  return {
    version: 1,
    provider: providers[0]?.kind ?? AUTO_ORDER[0]?.kind ?? "jspm.io",
    conditions: ["browser", "module"],
    pins: {},
    map: { imports: {} },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isPlainObject(value)) return false;
  for (const v of Object.values(value)) {
    if (typeof v !== "string") return false;
  }
  return true;
}

export function readLock(data: unknown): ResolveResult<LockShape> {
  if (!isPlainObject(data)) {
    return resolveFailure("lock-unreadable", " unreadable: lock");
  }
  const version = data["version"];
  if (version !== 1) {
    return resolveFailure("lock-unreadable", " unreadable: version");
  }
  const provider = data["provider"];
  if (typeof provider !== "string") {
    return resolveFailure("lock-unreadable", " unreadable: provider");
  }
  const conditionsRaw = data["conditions"];
  if (
    !Array.isArray(conditionsRaw) ||
    !conditionsRaw.every((x) => typeof x === "string")
  ) {
    return resolveFailure("lock-unreadable", " unreadable: conditions");
  }
  const pinsRaw = data["pins"];
  if (!isPlainObject(pinsRaw)) {
    return resolveFailure("lock-unreadable", " unreadable: pins");
  }
  const mapRaw = data["map"];
  if (!isPlainObject(mapRaw)) {
    return resolveFailure("lock-unreadable", " unreadable: map");
  }
  const importsRaw = mapRaw["imports"];
  if (!isStringRecord(importsRaw)) {
    return resolveFailure("lock-unreadable", " unreadable: map");
  }

  const pins: Record<string, Pin> = {};
  for (const [name, pinVal] of Object.entries(pinsRaw)) {
    if (!isPlainObject(pinVal)) {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const versionVal = pinVal["version"];
    if (typeof versionVal !== "string") {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const rangeVal = pinVal["range"];
    if (rangeVal !== undefined && typeof rangeVal !== "string") {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const entryVal = pinVal["entry"];
    if (entryVal !== undefined && typeof entryVal !== "string") {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const depsVal = pinVal["deps"];
    if (depsVal !== undefined && !isStringRecord(depsVal)) {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const cjsVal = pinVal["cjs"];
    if (cjsVal !== undefined && typeof cjsVal !== "boolean") {
      return resolveFailure("lock-unreadable", " unreadable: pins");
    }
    const pin: Pin = {
      version: versionVal,
      ...(rangeVal === undefined ? {} : { range: rangeVal }),
      ...(entryVal === undefined ? {} : { entry: entryVal }),
      ...(depsVal === undefined ? {} : { deps: depsVal }),
      ...(cjsVal === undefined ? {} : { cjs: cjsVal }),
    };
    pins[name] = pin;
  }

  const scopesRaw = mapRaw["scopes"];
  let scopes: Record<string, Record<string, string>> | undefined;
  if (scopesRaw !== undefined) {
    if (!isPlainObject(scopesRaw)) {
      return resolveFailure("lock-unreadable", " unreadable: map");
    }
    const outScopes: Record<string, Record<string, string>> = {};
    for (const [scope, entries] of Object.entries(scopesRaw)) {
      if (!isStringRecord(entries)) {
        return resolveFailure("lock-unreadable", " unreadable: map");
      }
      outScopes[scope] = entries;
    }
    scopes = outScopes;
  }

  const map: ImportMap =
    scopes === undefined
      ? { imports: importsRaw }
      : { imports: importsRaw, scopes };

  const lock: LockShape = {
    version: 1,
    provider,
    conditions: [...conditionsRaw],
    pins,
    map,
  };
  return { ok: true, value: lock };
}

export function writeLock(lock: LockShape): string {
  return JSON.stringify(lock);
}

export function lockCovers(lock: LockShape, declaration: Manifest): boolean {
  const names = Object.keys(declaration.dependencies).sort();
  if (names.length === 0) return Object.keys(lock.pins).length === 0;
  for (const name of names) {
    const pin = lock.pins[name];
    if (pin === undefined) return false;
    const declared = declaration.dependencies[name];
    if (declared === "*") continue;
    if (pin.range === undefined || pin.range !== declared) return false;
  }
  for (const [key, pin] of Object.entries(lock.pins)) {
    if (
      pin.range !== undefined &&
      !Object.hasOwn(declaration.dependencies, key)
    ) {
      return false;
    }
  }
  return true;
}

const EXACT = /^\d+\.\d+\.\d+(-[\w.]+)?(\+[\w.]+)?$/;

function isBare(spec: string): boolean {
  return (
    !spec.startsWith("./") &&
    !spec.startsWith("../") &&
    !spec.startsWith("/") &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(spec)
  );
}

function versionIn(
  pathname: string,
  pkgName: string,
): { readonly version: string; readonly entry: string } | undefined {
  const segments = pathname.split("/");
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (segment === undefined) continue;
    const found =
      /^(?:\*)?(?:npm:)?(.+?)@(\d+\.\d+\.\d+(?:-[\w.]+)?(?:\+[\w.]+)?)$/.exec(
        segment,
      );
    if (found === null) continue;
    const part = found[1];
    const version = found[2];
    if (part === undefined || version === undefined || !EXACT.test(version))
      continue;
    const previous = segments[i - 1];
    const cleanPrev =
      previous === undefined
        ? undefined
        : previous.replace(/^(?:\*)?(?:npm:)?/, "");
    const full = part.startsWith("@")
      ? `${cleanPrev ?? ""}/${part}`
      : cleanPrev !== undefined && cleanPrev.startsWith("@")
        ? `${cleanPrev}/${part}`
        : part;
    if (full !== pkgName) continue;
    const tailMarker = `${part}@${version}/`;
    const from = pathname.lastIndexOf(tailMarker);
    const entry = from === -1 ? "" : pathname.slice(from + tailMarker.length);
    return { version, entry };
  }
  return undefined;
}

export function pinsFromMap(map: ImportMap): Record<string, RegistryPin> {
  const flat: Record<string, string> = { ...map.imports };
  if (map.scopes !== undefined) {
    for (const scope of Object.keys(map.scopes).sort()) {
      const entries = map.scopes[scope];
      if (entries === undefined) continue;
      for (const key of Object.keys(entries).sort()) {
        const value = entries[key];
        if (flat[key] === undefined && value !== undefined) flat[key] = value;
      }
    }
  }
  const pins: Record<string, RegistryPin> = {};
  for (const spec of Object.keys(flat).sort()) {
    const value = flat[spec];
    if (
      value === undefined ||
      spec === "" ||
      spec.startsWith("X-") ||
      !isBare(spec)
    )
      continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const name = baseName(spec);
    const found = versionIn(url.pathname, name);
    if (found === undefined) continue;
    const deps: Record<string, string> = {};
    const declared = url.searchParams.get("deps");
    if (declared !== null) {
      for (const entry of declared.split(",")) {
        const at = entry.lastIndexOf("@");
        if (at <= 0) continue;
        const depName = entry.slice(0, at);
        const depVersion = entry.slice(at + 1);
        if (depName !== "" && EXACT.test(depVersion))
          deps[depName] = depVersion;
      }
    }
    const kept = pins[name];
    if (kept !== undefined) {
      if (kept.version !== found.version) continue;
      if (Object.keys(deps).length > 0) {
        pins[name] = { ...kept, deps: { ...kept.deps, ...deps } };
      }
      continue;
    }
    const entryVal =
      spec === name && found.entry !== "" ? found.entry : undefined;
    pins[name] = {
      version: found.version,
      ...(entryVal === undefined ? {} : { entry: entryVal }),
      deps,
    };
  }
  return pins;
}
