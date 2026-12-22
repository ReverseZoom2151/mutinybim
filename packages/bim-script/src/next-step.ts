/**
 * The `next` convention. A finding, warning or refusal that one call or one
 * argument fixes carries `next`: that call or argument, written the way the
 * caller sends it (a kit call in the script, a `bim_script_reference` lookup,
 * a tool argument). The code that refused picks it from what it knows, so
 * the same refusal always names the same step. `next` never guesses a value
 * only the script's author knows: it names where to find it instead. An
 * answer without `next` has no single fixed step; read its message.
 *
 * Inside a script, `scriptRefusalOf(err, { repairHint: true }).repair_hint.next`
 * is the same convention for a refused `ctx.edit`.
 */

/** Script kinds `defineScript` takes. */
export const SCRIPT_KIND_WORDS = 'kind: "part" | "layout" | "route"';

/** A lookup in the kit reference, in the call's own syntax. */
export function referenceSearch(term: string): string {
  return `bim_script_reference({ search: ${JSON.stringify(term)} })`;
}

/** Fixed `next` steps for refusals whose fix needs no value from the model. */
export const NEXT_STEP = {
  /** The script has no default export. */
  defineScript: 'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ... } })',
  /** The script doesn't import defineScript. */
  importDefineScript: 'import { defineScript } from "@permitzip/bim-script";',
  /** The script doesn't say its kind. */
  kind: SCRIPT_KIND_WORDS,
  /** A level given by its name: read the levels, or pass the level's id. */
  readLevels: "reads: { levels: true }",
  /** Strict provenance: an editing script writes a Storybook note. */
  storybookNote: 'ctx.note({ publicNote: "why this change was made" })',
  /** A library script the caller can't find. */
  listLibrary: 'bim_script_reference({ library: "list" })',
  /** An apply with nothing previewed. */
  previewFirst: "bim_run_script with the script, then bim_apply_output with its apply_with.args unchanged",
  /** A part-library script sent to bim_apply_output. */
  savePartTypes: "bim_save_part_type with the preview's apply_with.args unchanged",
  /** A model-editing script sent to bim_save_part_type. */
  applyEdits: "bim_apply_output with the preview's apply_with.args unchanged",
  /** An outside client's output without provenance. */
  outsideProvenance: "provenance: { script_hash, kit_version, client }",
  /** An outside client's output asks every time. */
  askEveryTime: 'approval: "ask_every_time"',
} as const;

/** A namespace call that takes the script context first. */
export function ctxFirstNext(ns: string, member: string, literal: string): string {
  return `${ns}.${member}(ctx${literal ? `, ${literal}` : ""})`;
}

/** Read the kind a kit call works from. */
export function readKindNext(kind: string): string {
  return `reads: { kinds: [${JSON.stringify(kind)}] }`;
}

/** The parameter values a script receives, as run's second argument. */
export function runValuesNext(ctx: string, values: string): string {
  return `run(${ctx}, ${values}) { ... ${values}.<name> ... }`;
}

/** A parameter with no default and no value. */
export function parameterValueNext(name: string): string {
  return `bim_run_script values: { ${JSON.stringify(name)}: <value> }, or a default for ${name} in parameters`;
}

/** Send the reads the script declares. */
export function declaredReadsNext(reads: string): string {
  return `reads: ${reads}`;
}

/** Lines around a script error, from a kept script. */
export function scriptLinesNext(scriptId: string, line: number): string {
  return `bim_script_reference({ script_id: ${JSON.stringify(scriptId)}, lines: { start: ${Math.max(1, line - 3)}, end: ${line + 3} } })`;
}

/** A run split into parts that each fit one undo step. */
export function splitRunNext(count: number): string {
  return `parameters start and count in the script, then values: { start: 0, count: ${count} }, then start: ${count}, and so on`;
}

function idList(ids: readonly string[]): string {
  return ids.slice(0, 8).map((id) => JSON.stringify(id)).join(", ");
}

/** A requested ID collides: give the new element a fresh one. */
export function freshIdNext(): string {
  return 'ctx.id("<prefix>") as the id of a new element';
}

/** An ID the request did not read. */
export function readIdsNext(ids: readonly string[]): string {
  return `reads: { ids: [${idList(ids)}] }`;
}

/** An ID the script could not find: look it up, don't replace it. */
export function findIdNext(ids: readonly string[]): string {
  const [first] = ids;
  return first === undefined ? "ctx.model.find(<id>)" : `ctx.model.find(${JSON.stringify(first)})`;
}

/** The kernel's words for a requested ID that is taken (`<id> already exists; choose a new id`). */
export const ID_TAKEN_WORDS = "already exists; choose a new id";

/** What a creation refusal adds when the existing ID was outside the script's reads (check.ts). */
export const UNSEEN_EXISTING_ID_WORDS = "This ID wasn't in the script's reads.";

/**
 * The `next` step for a kernel refusal outside the script (bim_run_script,
 * bim_check_output, bim_apply_output), from the refusal's code, IDs and
 * message. Only refusals with one fixed step have one, as in the in-script
 * repair hint: a taken requested ID the script could see takes a fresh ID,
 * and one it could not see is checked through reads.ids first (a taken
 * name or a copy collision, also already_exists, gets none);
 * element_not_found is looked up by ID, never replaced. wrong_kind,
 * invalid_value, unsupported_geometry and the others say what the request
 * needs in their message, and get no `next`.
 */
export function kernelRefusalNext(code: string | undefined, elementIds: readonly string[], message = ""): string | undefined {
  if (code === "already_exists") {
    // A taken name, a removed element's id or a copy collision is also already_exists: only a taken requested ID has a fixed step.
    if (!message.includes(ID_TAKEN_WORDS)) return undefined;
    return message.includes(UNSEEN_EXISTING_ID_WORDS) && elementIds.length > 0 ? readIdsNext(elementIds) : freshIdNext();
  }
  if (code === "element_not_found") return findIdNext(elementIds);
  return undefined;
}
