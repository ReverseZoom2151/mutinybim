// SPDX-License-Identifier: Apache-2.0
import { asElementId, type ModelState } from "../types";
import {
  COORDINATION_RESPONSIBILITY_ROLES, coordinationElementInput, coordinationStandings, trackCoordinationItem,
  type CoordinationInput, type CoordinationItemDraft, type CoordinationRegisterItem, type CoordinationResponsibilityScope,
} from "./coordination-register";

/** Attach a native zone to a draft of an existing kind; this does not save the row or assign a party. */
export function draftCoordinationResponsibilities(model: ModelState, item: CoordinationItemDraft,
  scope: Omit<CoordinationResponsibilityScope, "zone"> & { readonly zoneId: string; readonly lineageId: string }): CoordinationRegisterItem {
  const { zoneId, lineageId, ...claims } = scope;
  const row = model.elements[zoneId];
  const pin = coordinationElementInput(model, lineageId, asElementId(zoneId));
  if (row?.kind !== "zone" || !pin) throw new Error("Choose a live native zone for this interface.");
  const zone = { modelId: pin.modelId, lineageId: pin.lineageId, elementId: pin.elementId };
  const direct = (ref: CoordinationInput) => ref.kind === "element" && !ref.port && ref.modelId === zone.modelId &&
    ref.lineageId === zone.lineageId && ref.elementId === zone.elementId;
  const inputs = item.inputs.some(direct) ? item.inputs : [...item.inputs, pin];
  return trackCoordinationItem({ ...item, inputs, responsibilities: { ...claims, zone } });
}

/** Report responsibility evidence without selecting among alternatives or changing the shared register. */
export function coordinationResponsibilityMatrix(items: readonly CoordinationRegisterItem[], current: readonly CoordinationInput[]) {
  const scoped = items.filter((item) => item.basis.responsibilities !== undefined);
  const statuses = coordinationStandings(scoped, current);
  return scoped.map((item, index) => {
    const scope = item.basis.responsibilities!;
    const standing = statuses[index]!;
    const parties = new Map(scope.parties.map((party) => [party.id, party]));
    const roles = COORDINATION_RESPONSIBILITY_ROLES.map((role) => {
      const claim = scope.claims.find((row) => row.role === role);
      if (!claim || claim.state === "unresolved") return { role, status: "unresolved" as const, responsible: null,
        candidates: claim?.candidates.flatMap((id) => parties.get(id) ?? []) ?? [], note: claim?.note ?? "No assignment was declared." };
      const nominated = parties.get(claim.partyId);
      if (standing.status === "accepted" && nominated) return { role, status: "resolved" as const, responsible: nominated,
        candidates: [], note: claim.note };
      return { role, status: "needs_review" as const, responsible: null, candidates: nominated ? [nominated] : [], note: claim.note };
    });
    const deliverables = scope.deliverables.map((row) => row.state === "missing" ? row : {
      ...row, state: standing.status === "stale" ? "needs_review" as const : "received" as const,
    });
    return { itemId: item.basis.id, title: item.basis.title, zone: scope.zone, basisId: item.basisId, standing: standing.status, roles, deliverables };
  });
}
