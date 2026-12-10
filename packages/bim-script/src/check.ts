import {
  PART_VIEWS,
  PartGeometryUnavailableError,
  PartModelError,
  executeCommand,
  partConnectorServiceProblems,
  partTypeImportReport,
  partTypeIssues,
  partViewLinework,
  partViewSvg,
  previewEdit,
  withUpgradePolicy,
  type ModelState,
  type PartTypeDefinition,
  type PartView,
} from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { parseScriptOutput, type ScriptBranchAction, type ScriptOutput } from "./output";
import { kernelRefusalFields, type ScriptRefusal } from "./refusal";
import { sliceHoldsAll, type ModelSlice } from "./slice";

/**
 * The kit's checks (SCRIPTING-PROPOSAL §5.1), the same on a laptop, in a
 * sandbox, in CI and on the server: each batch through round 8's preflight
 * (`previewEdit`: refused-at, what it re-opens, quantity changes) in order,
 * optional lint on what each batch touched, and for part types the kernel's
 * part checks, the connector import report and a picture per view. Runs no
 * script code.
 */

export interface LintFinding {
  readonly severity: string;
  readonly message: string;
  readonly elementIds: readonly string[];
}

/** The host's lint over one batch (bim-lint's engine, scoped to the changed ids). */
export type OutputLint = (before: ModelState, after: ModelState, changedIds: readonly string[]) => readonly LintFinding[];

export interface CheckOptions {
  readonly lint?: OutputLint;
  /** Called once after all edit batches succeed with the post-script model and every touched element id. */
  readonly onAfterEdits?: (after: ModelState, touchedIds: readonly string[]) => void;
  /** Features the model server advertises (the slice's `features`): batches are decided under them, as the server will. */
  readonly features?: readonly string[];
  /** Part types: draw a picture of each view (needs the geometry engine; absent pictures are noted). Default true. */
  readonly pictures?: boolean;
  /**
   * The slice the script ran on. With it, a refusal for an id already on the model says when the script's reads
   * left that element's kind out, so the run couldn't see it (the usual cause on a second run).
   */
  readonly slice?: Pick<ModelSlice, "complete" | "reads" | "elements">;
}

/**
 * Words after an "already exists" refusal when the script couldn't have seen the element: it is on the model but
 * not in the slice, and the script's reads don't bring every element of its kind. "" otherwise: the kernel's own
 * words then say all there is (the script saw the id and made it again).
 */
export function unseenExistingWords(model: ModelState, slice: CheckOptions["slice"], refusal: ScriptRefusal): string {
  if (!slice || slice.complete || refusal.kernel_code !== "already_exists") return "";
  const unseen = refusal.element_ids.flatMap((id) => {
    const el = model.elements[id];
    return el && !Object.hasOwn(slice.elements, id) && !sliceHoldsAll(slice, el.kind) ? [{ id, kind: el.kind }] : [];
  });
  if (unseen.length === 0) return "";
  const kinds = [...new Set(unseen.map((u) => u.kind))];
  const others = kinds.filter((k) => k !== "level").map((k) => `"${k}"`);
  const fixes = [...(kinds.includes("level") ? ["set reads.levels to true"] : []), ...(others.length ? [`add ${others.join(", ")} to reads.kinds`] : [])];
  const one = unseen.length === 1;
  const it = one ? "it" : "them";
  return ` This script's reads don't bring ${kinds.map((k) => `"${k}"`).join(", ")} elements, so the run couldn't see that ${unseen.map((u) => u.id).join(", ")} ${one ? "is" : "are"} already on the model. To let the script find ${it} (and skip or change ${it}) instead of making ${it} again, ${fixes.join(" and ")}; or choose a new id.`;
}

function refusedWords(model: ModelState, options: CheckOptions, message: string, refusal: ScriptRefusal): string {
  const more = unseenExistingWords(model, options.slice, refusal);
  return more ? `${message.replace(/[.\s]*$/, ".")}${more}` : message;
}

export type BatchCheck = {
  readonly label: string;
  readonly steps: number;
  readonly reopens: readonly { readonly what: string; readonly because: string }[];
  readonly quantityChanges: readonly string[];
  readonly lint: readonly LintFinding[];
  /** Round 8's preflight fingerprint: an Approve card re-asks when the head no longer gives it. */
  readonly fingerprint: string;
} & ({ readonly status: "checked"; readonly message?: never } | ({ readonly status: "refused"; readonly message: string } & ScriptRefusal));

export interface PartCheck {
  readonly typeId: string;
  /** Blocking structural or schema problems (`partTypeIssues`): a type with problems cannot be saved. */
  readonly problems: readonly string[];
  /** Advisory connector-report warnings (`partTypeImportReport`): surfaced in checks and approvals; saving is still allowed. */
  readonly warnings: readonly string[];
  readonly pictures: Readonly<Partial<Record<PartView, string>>>;
  readonly notes: readonly string[];
}

export type OutputCheck =
  | { readonly kind: "edits"; readonly ok: boolean; readonly steps: number; readonly batches: readonly BatchCheck[] }
  | { readonly kind: "part_types"; readonly ok: boolean; readonly types: readonly PartCheck[] }
  | { readonly kind: "branch_action"; readonly ok: boolean; readonly action: ScriptBranchAction; readonly problems: readonly string[] };

/** Checks a script's output (raw JSON from a runner, or the kit's own) against `model`. Never commits. */
export function checkScriptOutput(model: ModelState, raw: unknown, options: CheckOptions = {}): OutputCheck {
  const features = new Set(options.features ?? []);
  return withModelStatePacks(model, () => withUpgradePolicy((f) => features.has(f), () => checkIn(model, raw, options)));
}

function checkIn(model: ModelState, raw: unknown, options: CheckOptions): OutputCheck {
  const output: ScriptOutput = parseScriptOutput(raw);
  if (output.kind === "part_types") {
    const types = output.types.map((t) => checkPart(t.typeId, t.definition, options.pictures ?? true));
    return { kind: "part_types", ok: types.every((t) => t.problems.length === 0), types };
  }
  if (output.kind === "branch_action") {
    const problems: string[] = [];
    const action = output.branchAction;
    if (action.action === "create" && action.fromRevision !== undefined && action.fromRevision > Number(model.revision)) {
      problems.push(`fromRevision (${action.fromRevision}) is newer than the model's current revision (${Number(model.revision)}).`);
    }
    return { kind: "branch_action", ok: problems.length === 0, action, problems };
  }
  const batches: BatchCheck[] = [];
  const touched = new Set<string>();
  let head = model;
  const scriptCheckCtx = { actorId: "script-runner", actor: { id: "script-runner", name: "Script", kind: "human" as const } };
  for (const [index, batch] of output.batches.entries()) {
    const preview = previewEdit(head, batch, { label: batch.label, context: scriptCheckCtx });
    if (preview.status === "refused") {
      const refusal = kernelRefusalFields(preview);
      batches.push({ label: batch.label, steps: batch.commands.length, status: "refused", message: refusedWords(head, options, preview.message, refusal), ...refusal, reopens: [], quantityChanges: [], lint: [], fingerprint: preview.fingerprint });
      return { kind: "edits", ok: false, steps: output.steps, batches };
    }
    // The next batch (or lint / post-edit clash check) needs the head after this one; the last batch without them doesn't.
    if (!options.lint && !options.onAfterEdits && index === output.batches.length - 1) {
      batches.push({ label: batch.label, steps: batch.commands.length, status: "checked", reopens: preview.reopens, quantityChanges: preview.quantityChanges, lint: [], fingerprint: preview.fingerprint });
      break;
    }
    const applied = executeCommand(head, batch, scriptCheckCtx);
    if (!applied.ok) {
      const refusal = kernelRefusalFields(applied.error);
      batches.push({ label: batch.label, steps: batch.commands.length, status: "refused", message: refusedWords(head, options, applied.error.message, refusal), ...refusal, reopens: [], quantityChanges: [], lint: [], fingerprint: preview.fingerprint });
      return { kind: "edits", ok: false, steps: output.steps, batches };
    }
    for (const id of applied.changedIds) touched.add(id);
    const lint = options.lint ? options.lint(head, applied.model, applied.changedIds) : [];
    batches.push({ label: batch.label, steps: batch.commands.length, status: "checked", reopens: preview.reopens, quantityChanges: preview.quantityChanges, lint, fingerprint: preview.fingerprint });
    head = applied.model;
  }
  options.onAfterEdits?.(head, [...touched]);
  return { kind: "edits", ok: true, steps: output.steps, batches };
}

function checkPart(typeId: string, def: PartTypeDefinition, pictures: boolean): PartCheck {
  const problems = [...partTypeIssues(def), ...partConnectorServiceProblems(def)].map((i) => `${i.field}: ${i.message}`);
  const report = partTypeImportReport(def);
  const warnings = report.problems.map((p) => `${p.connectorLabel}: ${p.message} (${p.nextStep}).`);
  const drawn: Partial<Record<PartView, string>> = {};
  const notes: string[] = [];
  // The view pictures draw the part's solid (kit bodies are all solid features); a hand-written definition of primitives only has none.
  if (pictures && problems.length === 0 && !def.model) notes.push("No pictures: this part is made of simple shapes with no 3D model to draw views from.");
  else if (pictures && problems.length === 0) {
    for (const view of PART_VIEWS) {
      try {
        drawn[view] = partViewSvg(partViewLinework(def, view, def.typeValues));
      } catch (err) {
        if (err instanceof PartModelError) {
          // A valid part whose drawing needs something this host doesn't have (an imported body file not loaded here).
          notes.push(`No pictures: ${err.message}.`);
          break;
        }
        if (!(err instanceof PartGeometryUnavailableError)) throw err;
        notes.push(`No ${view} picture: the geometry engine isn't loaded here.`);
        break;
      }
    }
  }
  return { typeId, problems, warnings, pictures: drawn, notes };
}
