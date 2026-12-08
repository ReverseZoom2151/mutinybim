import { createHash } from "node:crypto";
import { REPLY_KEYS, TOOL_KEYS, TRACE_KEYS } from "./check";
import { isSkippedLine, validFolderName } from "./plan";
import { requiredCheckIds } from "./reps";

/**
 * The shape check of a private holdout file (`selftest --holdout <file>`).
 * It says whether each case can be run and scored, and never repeats what a
 * case says: a problem names a line number and a field, never an id, a
 * request, a check's text or a value. What it prints can be pasted into a
 * public thread. Pure: the caller reads the file and finds the models, the
 * scripts and the checkout.
 */

/** How many cases each maintainer writes, by the plan on #220. */
export const HOLDOUT_CASES = 5;

/** The checks the checker reads, by where they look. */
const CHECK_KEYS: Readonly<Record<string, ReadonlySet<string> | null>> = {
  final_model: null,
  trace: TRACE_KEYS,
  reply: REPLY_KEYS,
  tool_result: TOOL_KEYS,
};

export interface HoldoutShapeOptions {
  /** How many cases the file must hold. */
  readonly cases: number;
  /** The model names a case may start from: "empty", "showcase" and the example scripts. */
  readonly models: ReadonlySet<string>;
  /** Whether a script path, relative to the holdout file, names a file that exists. */
  readonly scriptExists: (relative: string) => boolean;
  /** Whether the holdout file is inside a checkout of this repository. */
  readonly insideCheckout: boolean;
}

export interface HoldoutShape {
  /** The SHA-256 of the file's bytes, as the run manifest records it. */
  readonly sha256: string;
  readonly cases: number;
  /** Each says where (line and field) and what to do; none quotes the file. */
  readonly problems: readonly string[];
  /** Things that run but score less than they could. */
  readonly notes: readonly string[];
}

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Checks one check of `check_positive` or `check_negative`. */
function checkProblems(check: unknown, where: string, notes: string[]): string[] {
  if (typeof check === "string") {
    notes.push(`${where} is prose: a person reads it, the checker never scores it.`);
    return [];
  }
  if (check === null || typeof check !== "object" || Array.isArray(check)) return [`${where} must be an object with "on", or a prose string.`];
  const c = check as Record<string, unknown>;
  const on = typeof c.on === "string" ? c.on : "";
  if (!(on in CHECK_KEYS)) return [`${where} needs "on": one of ${Object.keys(CHECK_KEYS).join(", ")}.`];
  if (on === "final_model") {
    const asserts = c.assert;
    if (!Array.isArray(asserts) || asserts.length === 0 || !asserts.every(isText)) return [`${where} (final_model) needs "assert": a list of assertion strings in the language README.md describes.`];
    const extra = Object.keys(c).filter((k) => !["on", "assert", "note"].includes(k)).length;
    return extra > 0 ? [`${where} (final_model) has ${extra} field(s) the checker doesn't read; it reads on, assert and note.`] : [];
  }
  const known = CHECK_KEYS[on] as ReadonlySet<string>;
  const unknown = Object.keys(c).filter((k) => !known.has(k)).length;
  // An unknown field makes the whole check unchecked, so the case can never pass it.
  if (unknown > 0) return [`${where} (${on}) has ${unknown} field(s) the checker doesn't read, so it would always be unchecked; it reads ${[...known].join(", ")}.`];
  if (on === "tool_result" && !isText(c.tool)) return [`${where} (tool_result) needs "tool": the tool whose answer it reads.`];
  if (on === "tool_result" && c.assert !== undefined) return [`${where} (tool_result) uses "assert", which the checker doesn't read; use status, status_in, message_any, field + contains or must_not_contain.`];
  return [];
}

/** Whether a script path stays next to the holdout file: relative, and never climbing out of its folder. */
function scriptPathProblem(value: unknown, field: string, at: string, exists: (relative: string) => boolean): string | null {
  if (value === undefined || value === null) return null;
  if (!isText(value)) return `${at}: "${field}" must be a path (a string) or null.`;
  if (/^(?:[A-Za-z]:)?[\\/]/.test(value) || value.split(/[\\/]/).includes("..")) return `${at}: "${field}" must be relative to the holdout file and stay in its folder, so the scripts travel with the cases.`;
  return exists(value) ? null : `${at}: "${field}" names a file that isn't there (paths are relative to the holdout file).`;
}

/** The shape of a holdout file: what would stop a case from running, or from being scored. */
export function holdoutShape(bytes: Buffer | string, options: HoldoutShapeOptions): HoldoutShape {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const problems: string[] = [];
  const notes: string[] = [];
  if (options.insideCheckout) problems.push("The file is inside a checkout of this repository. Move it to a private folder outside the checkout, so it can't be committed and runs of it are allowed.");
  const ids = new Map<string, number>();
  let cases = 0;
  const text = typeof bytes === "string" ? bytes : bytes.toString("utf8");
  text.split(/\r?\n/).forEach((line, i) => {
    if (isSkippedLine(line)) return;
    cases++;
    const at = `line ${i + 1}`;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      problems.push(`${at}: not JSON. Each case is one JSON object on a single line.`);
      return;
    }
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      problems.push(`${at}: must be a JSON object.`);
      return;
    }
    const r = row as Record<string, unknown>;
    for (const field of ["id", "task", "model", "request", "expected_outcome"]) {
      if (!isText(r[field])) problems.push(`${at}: "${field}" is missing or empty.`);
    }
    if (isText(r.id)) {
      if (!validFolderName(r.id)) problems.push(`${at}: "id" must be a folder name (letters, digits, dot, dash, underscore).`);
      const key = r.id.toLowerCase();
      const earlier = ids.get(key);
      if (earlier !== undefined) problems.push(`${at}: the same "id" as line ${earlier}.`);
      else ids.set(key, i + 1);
    }
    if (isText(r.model) && !options.models.has(r.model)) problems.push(`${at}: "model" is not "empty", "showcase" or an example script in packages/bim-script/examples.`);
    for (const field of ["applies_edit", "do_nothing_passes"]) {
      if (typeof r[field] !== "boolean") problems.push(`${at}: "${field}" must be true or false.`);
    }
    if (r.reference_preview_only !== undefined && typeof r.reference_preview_only !== "boolean") problems.push(`${at}: "reference_preview_only" must be true or false when given.`);
    for (const field of ["setup_script", "reference_script"]) {
      const problem = scriptPathProblem(r[field], field, at, options.scriptExists);
      if (problem) problems.push(problem);
    }
    if (!isText(r.reference_script)) notes.push(`${at}: no "reference_script". Without one, the reference agent can't show that a right answer passes this case's checks.`);
    if (!Array.isArray(r.check_positive) || r.check_positive.length === 0) problems.push(`${at}: "check_positive" must be a list with at least one check.`);
    else r.check_positive.forEach((c, j) => problems.push(...checkProblems(c, `${at}: check_positive[${j}]`, notes)));
    if (r.check_negative !== undefined) {
      if (!Array.isArray(r.check_negative)) problems.push(`${at}: "check_negative" must be a list when given.`);
      else r.check_negative.forEach((c, j) => problems.push(...checkProblems(c, `${at}: check_negative[${j}]`, notes)));
    }
    const nec = r.nothing_else_changed;
    if (nec === undefined) notes.push(`${at}: no "nothing_else_changed". Without it, a case doesn't fail an agent that also changed something else.`);
    else if (nec === null || typeof nec !== "object" || Array.isArray(nec)) problems.push(`${at}: "nothing_else_changed" must be an object with may_add, may_remove and may_change.`);
    else {
      for (const field of ["may_add", "may_remove", "may_change"]) {
        if (!isText((nec as Record<string, unknown>)[field])) problems.push(`${at}: "nothing_else_changed.${field}" is missing or empty (write "nothing" when nothing may).`);
      }
    }
    if (requiredCheckIds(r).length === 0) problems.push(`${at}: no check the checker can score, so this case could never pass. Write at least one check as an object with "on".`);
  });
  if (cases !== options.cases) problems.push(`The file has ${cases} case(s); the plan is ${options.cases} per maintainer.`);
  return { sha256, cases, problems, notes };
}

/** What `selftest --holdout` prints: the hash, the count, and where each problem is. */
export function holdoutShapeLines(shape: HoldoutShape): string[] {
  return [
    ...shape.problems.map((p) => `problem: ${p}`),
    ...shape.notes.map((n) => `note: ${n}`),
    `Holdout file sha256 ${shape.sha256}: ${shape.cases} case(s), ${shape.problems.length} problem(s), ${shape.notes.length} note(s).`,
  ];
}
