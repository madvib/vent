export function baseName(spec: string): string {
  if (spec.startsWith("@")) {
    const slash = spec.indexOf("/", 1);
    if (slash === -1) return spec;
    const second = spec.indexOf("/", slash + 1);
    if (second === -1) return spec;
    return spec.slice(0, second);
  }
  const slash = spec.indexOf("/");
  if (slash === -1) return spec;
  return spec.slice(0, slash);
}

export function parseSpec(spec: string): {
  readonly name: string;
  readonly range: string | undefined;
} {
  if (spec.startsWith("@")) {
    const slash = spec.indexOf("/", 1);
    if (slash === -1) return { name: spec, range: undefined };
    const at = spec.indexOf("@", 1);
    if (at === -1 || at < slash) {
      const second = spec.indexOf("/", slash + 1);
      return {
        name: second === -1 ? spec : spec.slice(0, second),
        range: undefined,
      };
    }
    const rest = spec.slice(at + 1);
    const cut = rest.indexOf("/");
    const range = cut === -1 ? rest : rest.slice(0, cut);
    return { name: spec.slice(0, at), range: range === "" ? undefined : range };
  }
  const at = spec.indexOf("@");
  if (at === -1) return { name: baseName(spec), range: undefined };
  const rest = spec.slice(at + 1);
  const cut = rest.indexOf("/");
  const range = cut === -1 ? rest : rest.slice(0, cut);
  return {
    name: baseName(spec.slice(0, at)),
    range: range === "" ? undefined : range,
  };
}

export function mentionsUrl(url: string, name: string): boolean {
  const at = url.indexOf(`${name}@`);
  if (at !== -1) {
    const before = at === 0 ? "" : url[at - 1];
    if (before === "" || before === "/" || before === ":") return true;
  }
  return url.includes(`/${name}/`) || url.includes(`/${name}?`);
}

export function qualifySpecs(
  specs: ReadonlyArray<string>,
  ranges: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  const names = Object.keys(ranges).sort((a, b) => b.length - a.length);
  return specs.map((spec) => {
    for (const name of names) {
      if (spec !== name && !spec.startsWith(`${name}/`)) continue;
      const range = ranges[name];
      if (range !== undefined && range !== "")
        return `${name}@${range}${spec.slice(name.length)}`;
    }
    return spec;
  });
}
