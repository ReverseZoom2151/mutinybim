import { z } from "zod";

/** The kernel's refusal code and named element IDs, beside the original message. */
export const scriptRefusalSchema = z.object({
  kernel_code: z.string().min(1),
  element_ids: z.array(z.string()),
});

/**
 * One fixed next step for a known refusal, at the saved revision the script read.
 * A hint is advice for the script's author. Nothing retries or edits on its behalf.
 */
export interface ScriptRepairHint {
  /** `use_fresh_id`: the ID is taken. `add_to_reads`: the ID is outside what the script reads. `check_id`: the model has no such ID. */
  readonly action: "use_fresh_id" | "add_to_reads" | "check_id";
  readonly element_ids: readonly string[];
  /** The saved model revision the script read when the edit was refused. */
  readonly revision: number;
  readonly text: string;
}

export interface ScriptRefusal {
  readonly kernel_code: string;
  readonly element_ids: readonly string[];
  /** Only with `scriptRefusalOf(err, { repairHint: true })`, and only for already_exists and element_not_found. */
  readonly repair_hint?: ScriptRepairHint;
}

/** Where the refused edit ran: the saved revision read, and whether a missing ID lies outside the script's reads. */
export interface ScriptRefusalSite {
  readonly revision: number;
  readonly outsideReads?: boolean;
}

interface StoredRefusal {
  readonly kernel_code: string;
  readonly element_ids: readonly string[];
  readonly site?: ScriptRefusalSite;
}

const kernelRefusals = new WeakMap<object, StoredRefusal>();

type KernelRefusalData = { readonly code: string; readonly elementIds: readonly string[] };

/** The same data at check and run, using the kernel's own code and element IDs. */
export function kernelRefusalFields(error: KernelRefusalData): ScriptRefusal {
  return { kernel_code: error.code, element_ids: [...error.elementIds] };
}

/** Mark an error thrown by an edit that the kernel refused. */
export function markScriptRefusal<E extends Error>(error: E, refusal: KernelRefusalData, site?: ScriptRefusalSite): E {
  kernelRefusals.set(error, { ...kernelRefusalFields(refusal), ...(site ? { site } : {}) });
  return error;
}

const quoted = (ids: readonly string[]) => ids.length ? ids.map((id) => `"${id}"`).join(", ") : "The named element";

function repairHintOf(refusal: StoredRefusal): ScriptRepairHint | undefined {
  const site = refusal.site;
  if (!site) return undefined;
  const ids = [...refusal.element_ids];
  const at = `revision ${site.revision}`;
  if (refusal.kernel_code === "already_exists") {
    return { action: "use_fresh_id", element_ids: ids, revision: site.revision,
      text: `${quoted(ids)} already exists at ${at}. Make a new ID with ctx.id() and edit once more, or edit the existing element instead.` };
  }
  if (refusal.kernel_code !== "element_not_found") return undefined;
  return site.outsideReads
    ? { action: "add_to_reads", element_ids: ids, revision: site.revision,
      text: `${quoted(ids)} is outside what this script reads at ${at}. Add the ID to reads.ids and run the script again.` }
    : { action: "check_id", element_ids: ids, revision: site.revision,
      text: `${quoted(ids)} is not in the model at ${at}. Check the ID against ctx.model; do not guess a replacement.` };
}

/**
 * Read the kernel details from an error thrown by `ctx.edit()`.
 * With `{ repairHint: true }`, a known refusal also carries one fixed next step.
 */
export function scriptRefusalOf(error: unknown, options?: { readonly repairHint?: boolean }): ScriptRefusal | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const refusal = kernelRefusals.get(error);
  if (!refusal) return undefined;
  const hint = options?.repairHint === true ? repairHintOf(refusal) : undefined;
  return { kernel_code: refusal.kernel_code, element_ids: [...refusal.element_ids], ...(hint ? { repair_hint: hint } : {}) };
}
