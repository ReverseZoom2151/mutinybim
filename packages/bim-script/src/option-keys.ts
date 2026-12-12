import { ScriptRunError } from "./context";

/**
 * Compile-time checked runtime guard against misspelled or unsupported option keys
 * on script-kit specs (which escape TypeScript's excess-property check whenever a
 * spec is built in a variable or spread).
 */
export function knownOptionKeys<T extends object>(keys: Record<keyof T, true>): ReadonlySet<string> {
  return new Set(Object.keys(keys));
}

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

/** The option `key` most likely meant: the same letters in another case, else a few letters away (`widht` → `width`). */
function closestOption(key: string, options: readonly string[]): string | undefined {
  const lower = key.toLowerCase();
  const sameCase = options.find((o) => o.toLowerCase() === lower);
  if (sameCase) return sameCase;
  const most = Math.min(4, Math.max(2, Math.floor(key.length / 4)));
  return options
    .filter((o) => Math.abs(o.length - key.length) <= most)
    .map((o) => ({ o, d: editDistance(lower, o.toLowerCase()) }))
    .filter((x) => x.d <= most)
    .sort((a, b) => a.d - b.d || a.o.localeCompare(b.o))[0]?.o;
}

/**
 * Refuses a spec that holds an option the helper doesn't read, so a typo never
 * builds something with the option quietly left out. Names each unknown option
 * and the closest real one ("did you mean"), then every option the helper takes.
 * Throws the kit's `ScriptRunError`, so the run reports the script line.
 * An option set to `undefined` is left alone: it says nothing.
 */
export function assertKnownOptions<T extends object>(
  spec: T,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  const unknown = Object.entries(spec)
    .filter(([key, value]) => value !== undefined && !allowed.has(key))
    .map(([key]) => key);
  if (unknown.length === 0) return;
  const options = [...allowed];
  const each = unknown.map((key) => {
    const near = closestOption(key, options);
    return near ? `"${key}" (did you mean "${near}"?)` : `"${key}"`;
  });
  throw new ScriptRunError(
    `Unknown ${label} option${unknown.length > 1 ? "s" : ""} ${each.join(", ")}. ` +
      `Use ${options.join(", ")}.`,
  );
}
