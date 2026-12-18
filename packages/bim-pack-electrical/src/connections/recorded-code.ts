import { recordedCodeOutsideNec, type ProjectElectricalAdoption } from "@permitzip/bim-calc";
import { readActiveCodeAdoptions, recordSlots, type ModelState } from "@permitzip/bim-kernel";

export interface ModelElectricalCodeRecord {
  readonly adoption: ProjectElectricalAdoption | null;
  readonly jurisdiction: string | null;
}

/**
 * Reads active model-level `code_of_record.electrical` and `jurisdiction` determinations
 * (ignoring superseded/rejected records), matching `ctx.calc`.
 */
export function readModelElectricalCodeRecord(model: Pick<ModelState, "elements">): ModelElectricalCodeRecord {
  const { jurisdiction, byDomain } = readActiveCodeAdoptions(model, { electrical: "NEC" });
  const hit = byDomain.electrical;
  const adoption: ProjectElectricalAdoption | null = hit
    ? { codeName: hit.codeName, edition: hit.edition, status: hit.status, ...(hit.instrument ? { instrument: hit.instrument } : {}), ...(jurisdiction ? { jurisdiction } : {}) }
    : null;
  return { adoption, jurisdiction };
}

const outsideNec = new WeakMap<ModelState["elements"], { readonly code: string | null }>();

/**
 * The model's recorded electrical code when it clearly isn't the NEC
 * (`recordedCodeOutsideNec`), else null. Every schedule cell and tag asks, so
 * the answer is kept per model state: one read of its decisions. Not for a
 * draft, whose elements still change.
 */
export function modelCodeOutsideNec(model: Pick<ModelState, "elements">): string | null {
  const known = outsideNec.get(model.elements);
  if (known) return known.code;
  const { adoption } = readModelElectricalCodeRecord(model);
  const code = adoption ? recordedCodeOutsideNec(adoption) : null;
  if (recordSlots(model.elements)) outsideNec.set(model.elements, { code });
  return code;
}
