import { editDistance } from "@permitzip/bim-kernel";
import { ScriptRunError } from "./context";

/**
 * Compile-time checked runtime guard against misspelled or unsupported option keys
 * on script-kit specs (which escape TypeScript's excess-property check whenever a
 * spec is built in a variable or spread).
 */
export function knownOptionKeys<T extends object>(keys: Record<keyof T, true>): ReadonlySet<string> {
  return new Set(Object.keys(keys));
}

/** The option `key` most likely meant: the same letters in another case, else a near spelling (`widht` → `width`). A two-letter key only matches one letter away, so `to` never suggests `by`. */
function closestOption(key: string, options: readonly string[]): string | undefined {
  const lower = key.toLowerCase();
  const sameCase = options.find((o) => o.toLowerCase() === lower);
  if (sameCase) return sameCase;
  const most = Math.min(4, Math.max(1, Math.floor(key.length / 3)));
  return options
    .filter((o) => Math.abs(o.length - key.length) <= most)
    .map((o) => ({ o, d: editDistance(lower, o.toLowerCase(), { adjacentSwaps: true }) }))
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
