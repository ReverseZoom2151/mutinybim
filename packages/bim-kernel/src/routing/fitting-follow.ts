import { refuse } from "../command-core";
import type { BimElement } from "../types";
import { chooseFitting } from "./follow-core";
import { familyMismatch, fittingFamilies, fittingFamily, resolveParams } from "./fittings/library";
import { doubleFamilyFor, isDoubleBranch } from "./hosted-double";
import { branchLabelOnFace } from "../registry/fitting-family-point";
import { runLabel } from "./validate";
import { ELBOW_FITTING, type MepSystem, type RunFitting, type RunSize } from "./types";
import { jointIssue, pipeParams } from "./pipe/families";
import { PIPE_JOINT_END_TYPE_PARAM, PIPE_JOINT_PARAM, pipeJointEndType, pipeJointLabel } from "./pipe/specs";

/**
 * A fitting whose ports just took a new size keeps its type when the type is
 * made in that shape. When it isn't (a smooth radius elbow on a run resized
 * to round, a concentric transition whose ends are now rectangular and
 * round, a 45° entry tap on a branch resized to round), it takes the
 * system's choice for the new shape, and the edit says which and why.
 */
export interface Refit {
  readonly fitting: RunFitting;
  /** What changed, in the operator's words; null when the fitting kept its type and joint. */
  readonly note: string | null;
}

export function refitForSize(elements: Readonly<Record<string, BimElement>>, system: MepSystem, f: RunFitting, main?: RunSize): Refit {
  if (!f.family) return { fitting: f, note: null };
  const family = fittingFamily(f.family);
  if (!family) return { fitting: f, note: null };
  const host = f.host ? elements[f.host.segmentId] : undefined;
  const sizes = f.fittingType === "accessory" && host?.kind === "run_segment" ? [host.size] : f.ports.map((p) => p.size);
  const trunk = main ?? (host?.kind === "run_segment" ? host.size : undefined);
  const why = familyMismatch(family, { fittingType: f.fittingType, domain: f.domain, sizes, systemKind: system.systemKind, ...(f.angleDeg !== undefined ? { angleDeg: f.angleDeg } : {}), ...(trunk ? { main: trunk } : {}) });
  if (!why) {
    // A family can fit both products even when their joints differ. Only replace
    // a known, incompatible joint. An unavailable add-on must keep its data.
    const size = sizes[0];
    const old = family.pipe && pipeJointEndType(f.params);
    if (!family.pipe || !f.params || !old || !pipeJointLabel(old) || !jointIssue(family, f.params, size)) return { fitting: f, note: null };
    const { [PIPE_JOINT_PARAM]: _joint, [PIPE_JOINT_END_TYPE_PARAM]: _endType, ...other } = f.params;
    const params = pipeParams(family, size, other);
    const joint = pipeJointEndType(params);
    if (!joint || jointIssue(family, params, size)) return { fitting: f, note: null };
    return { fitting: { ...f, params }, note: `The ${runLabel(elements, f)} now uses ${pipeJointLabel(joint) ?? joint} in place of ${pipeJointLabel(old)}` };
  }
  // A hosted accessory has no ports to reconnect. Leave its own family in
  // place so the normal product check refuses an incompatible host.
  if (f.fittingType === "accessory" && !f.ports.length) return { fitting: f, note: null };
  const name = runLabel(elements, f);
  let choice: ReturnType<typeof chooseFitting>;
  try {
    // Replacing a trapped turn with the system's ordinary elbow would lose the water seal.
    // Only choose a single compatible dimensioned equivalent. The pack owns product coverage.
    let equivalent: { family: string } | undefined;
    if (family.pipe?.form === "trap" && f.fittingType === ELBOW_FITTING) {
      const matches = fittingFamilies().filter(candidate => candidate.pipe?.form === "trap" && candidate.pipe.trapDimensions &&
        !familyMismatch(candidate, { fittingType: f.fittingType, domain: f.domain, sizes, systemKind: system.systemKind,
          ...(f.angleDeg !== undefined ? { angleDeg: f.angleDeg } : {}) }));
      const [match] = matches;
      if (!match || matches.length !== 1) refuse("profile_incompatible", `No single matching trap is available. Choose a supported size and material or replace the trap first.`, [f.id]);
      equivalent = { family: match.id };
    }
    choice = chooseFitting(system, f.fittingType, f.domain, sizes, f.angleDeg, trunk, undefined, equivalent);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    refuse("profile_incompatible", `The ${name} can't follow the new size: ${why}, and ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`, [f.id]);
  }
  // A double fitting stays double: the system's choice for one branch, as its double (`hosted-double.ts`).
  if (isDoubleBranch(f) && choice.fields.family) {
    const double = doubleFamilyFor(choice.fields.family);
    if (!double) refuse("profile_incompatible", `The ${name} can't follow the new size: ${why}, and no double fitting is made for the system's choice here`, [f.id]);
    choice = { fields: { family: double.id, params: resolveParams(double, choice.fields.params) }, branchLabel: double.name };
  }
  const next = fittingFamily(choice.fields.family ?? "");
  if (family.pipe?.form === "trap" && next?.pipe?.form !== "trap") {
    refuse("profile_incompatible", "Changing this fitting would remove the water seal. Select a compatible trap or keep the existing pipe.", [f.id]);
  }
  const { coefficientOverride: _cleared, family: _old, params: _oldParams, ...rest } = f;
  const label = choice.branchLabel ? branchLabelOnFace(choice.fields.family, choice.branchLabel, rest.host?.face) : null;
  const fitting: RunFitting = { ...rest, ...choice.fields, ...(label ? { label } : {}) };
  return { fitting, note: `The ${name} is now a ${next?.name.toLowerCase() ?? choice.fields.family}: ${why.charAt(0).toLowerCase()}${why.slice(1)}` };
}

/** Refit every touched fitting in a working copy after a resize; returns what changed, in words. */
export function refitTouched(working: Record<string, BimElement>, touched: Iterable<string>): string[] {
  const notes: string[] = [];
  for (const id of touched) {
    const f = working[id];
    if (f?.kind !== "run_fitting") continue;
    const system = working[f.systemId];
    if (system?.kind !== "mep_system") continue;
    const r = refitForSize(working, system, f);
    if (!r.note) continue;
    working[id] = r.fitting;
    notes.push(r.note);
  }
  return notes;
}
