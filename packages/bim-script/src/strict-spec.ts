import { ScriptRunError } from "./context";

/** Edits (insert, delete, substitute) that turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row.push(Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** The option `key` most likely meant: same letters in another case, else a few letters away (`widht` → `width`). */
function closestOption(key: string, options: readonly string[]): string | undefined {
  const lower = key.toLowerCase();
  const sameCase = options.find((o) => o.toLowerCase() === lower);
  if (sameCase) return sameCase;
  const most = Math.max(2, Math.floor(key.length / 4));
  return options
    .map((o) => ({ o, d: editDistance(lower, o.toLowerCase()) }))
    .filter((x) => x.d <= most)
    .sort((a, b) => a.d - b.d || a.o.localeCompare(b.o))[0]?.o;
}

/**
 * Refuses a kit helper's spec that holds an option the helper doesn't read
 * (`building.stair` with `widht`), so a typo never builds something with the
 * option quietly left out. Names each unknown option, the closest real one,
 * and every option the helper takes. Keys set to `undefined` are left alone.
 */
export function refuseUnknownOptions(helper: string, spec: object, options: readonly string[]): void {
  const unknown = Object.entries(spec)
    .filter(([key, value]) => value !== undefined && !options.includes(key))
    .map(([key]) => key);
  if (unknown.length === 0) return;
  const each = unknown.map((key) => {
    const near = closestOption(key, options);
    return near ? `"${key}" (did you mean "${near}"?)` : `"${key}"`;
  });
  const one = unknown.length === 1;
  throw new ScriptRunError(
    `${helper} has no option${one ? "" : "s"} ${each.join(", ")}, so ${one ? "it" : "they"} would be ignored. Fix the name or remove ${one ? "it" : "them"}. ${helper} takes: ${options.join(", ")}.`,
  );
}
