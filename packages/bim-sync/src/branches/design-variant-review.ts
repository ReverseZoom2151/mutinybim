import { branchModelId, canonicalJson, isBranchId, type BimElement, type BranchRef, type SavedVersion } from "@permitzip/bim-kernel";
import type { SyncClient } from "../client";

type Reader = Pick<SyncClient, "confirmedModel" | "request">;
type Pin = { readonly versionId: string; readonly revision: number };
type RelatedRequirement = { readonly id: string; readonly statement: string; readonly reference: string };
type OpenAssumption = { readonly id: string; readonly statement: string };
type ReviewRole = { readonly id: string; readonly role: string; readonly forInterfaceIds: readonly string[] };
type InterfaceSpec = { readonly id: string; readonly label: string; readonly elementIds: readonly string[] };
export interface DesignVariantSelection {
  readonly branchId: string;
  readonly saved: Pin;
  readonly title: string;
  readonly requirements: readonly RelatedRequirement[];
  readonly openAssumptions: readonly OpenAssumption[];
  readonly reviewRoles: readonly ReviewRole[];
}
export interface DesignVariantReviewSpec {
  readonly baseModelId: string;
  readonly frozenBase: Pin;
  readonly elementIds: readonly string[];
  readonly interfaces: readonly InterfaceSpec[];
  readonly variants: readonly DesignVariantSelection[];
}
type ChangedField = "geometry" | "placement" | "assembly_type" | "modeled_requirements" | "service_interface" | "reference_frame";
type Delta = {
  readonly elementId: string;
  readonly state: "added" | "removed" | "changed" | "unchanged" | "absent_both" | "unread" | "ambiguous" | "unsupported";
  readonly beforeKind: string | null;
  readonly afterKind: string | null;
  readonly changed: readonly ChangedField[];
};
type VariantBase = {
  readonly branchId: string; readonly title: string;
  readonly requirements: readonly RelatedRequirement[]; readonly openAssumptions: readonly OpenAssumption[];
  readonly reviewRoles: readonly ReviewRole[];
};
type VariantResult = VariantBase & (
  | { readonly state: "not_reviewed"; readonly reason: string }
  | { readonly state: "compared"; readonly modelId: string; readonly saved: Pin; readonly branchState: BranchRef["state"];
    readonly deltas: readonly Delta[];
    readonly interfaces: readonly { readonly id: string; readonly label: string; readonly elementIds: readonly string[];
      readonly state: "changed_in_scope" | "unchanged_in_scope" | "unresolved"; readonly affectedIds: readonly string[] }[] }
);
export type DesignVariantReview = {
  readonly schema: "design-variant-review/1"; readonly purpose: "review_only"; readonly modelId: string; readonly frozenBase: Pin;
} & (
  | { readonly state: "not_reviewed"; readonly reason: string }
  | { readonly state: "review_packet"; readonly variants: readonly VariantResult[] }
);

const text = (value: string, max = 200) => !!value.trim() && value.length <= max;
const pinIsValid = (pin: Pin) => text(pin.versionId, 100) && Number.isSafeInteger(pin.revision) && pin.revision >= 0;
const distinct = (ids: readonly string[]) => ids.every((id) => text(id)) && new Set(ids).size === ids.length;
const MAX_SELECTED = 56;
const MAX_VARIANTS = 6;

function scopeProblem(spec: DesignVariantReviewSpec): string | null {
  if (!text(spec.baseModelId) || spec.baseModelId.includes("~") || !pinIsValid(spec.frozenBase)) {
    return "Choose one named, saved revision of the base model.";
  }
  if (!spec.elementIds.length || spec.elementIds.length > MAX_SELECTED || !distinct(spec.elementIds)) {
    return `Select one to ${MAX_SELECTED} distinct model record IDs.`;
  }
  if (!spec.variants.length || spec.variants.length > MAX_VARIANTS || !distinct(spec.variants.map((v) => v.branchId))) {
    return `Select one to ${MAX_VARIANTS} distinct model branches.`;
  }
  const allowed = new Set(spec.elementIds);
  const interfaceIds = new Set(spec.interfaces.map((i) => i.id));
  if (spec.interfaces.length > 12 || !distinct(spec.interfaces.map((i) => i.id)) ||
    spec.interfaces.some((i) => !text(i.label) || !i.elementIds.length || !distinct(i.elementIds) || i.elementIds.some((id) => !allowed.has(id)))) {
    return "Name each coordination interface and list only elements selected for review.";
  }
  for (const v of spec.variants) {
    if (!isBranchId(v.branchId) || !pinIsValid(v.saved) || !text(v.title) ||
      v.requirements.length > 20 || !distinct(v.requirements.map((r) => r.id)) || v.requirements.some((r) => !text(r.statement, 600) || !text(r.reference)) ||
      v.openAssumptions.length > 20 || !distinct(v.openAssumptions.map((a) => a.id)) || v.openAssumptions.some((a) => !text(a.statement, 600)) ||
      v.reviewRoles.length > 12 || !distinct(v.reviewRoles.map((a) => a.id)) ||
      v.reviewRoles.some((a) => !text(a.role) || !distinct(a.forInterfaceIds) || a.forInterfaceIds.some((id) => !interfaceIds.has(id)))) {
      return "Name exact saved variant revisions, their review requirements, open assumptions and requested review roles.";
    }
  }
  return null;
}

const versionByPin = (rows: readonly SavedVersion[], modelId: string, pin: Pin, serverHead: number): SavedVersion | null => {
  const found = rows.filter((x) => x.versionId === pin.versionId && x.modelId === modelId && x.revision === pin.revision && x.revision <= serverHead);
  return found.length === 1 ? found[0]! : null;
};

const fields = (...names: readonly string[]) => names;
// Deliberate, review-relevant fields only. Values, author notes and metadata never leave the reader in the packet.
const PROJECTED: Readonly<Record<string, Partial<Record<ChangedField, readonly string[]>>>> = {
  room: { geometry: fields("outline", "areaSqM"), placement: fields("placement", "partition"), modeled_requirements: fields("number", "name", "values") },
  space: { geometry: fields("bounds", "ceilingHeightMm", "slabToSlabMm"), placement: fields("levelId", "partition", "parentId"), modeled_requirements: fields("number", "name", "values", "use", "occupants", "block", "estimateCounting") },
  wall: { geometry: fields("start", "end", "thickness", "height", "bodyProfile"), placement: fields("placement", "partition"), assembly_type: fields("typeId", "classId", "wallType"), modeled_requirements: fields("values") },
  slab: { geometry: fields("outline", "thickness"), placement: fields("placement", "partition"), assembly_type: fields("typeId", "classId"), modeled_requirements: fields("values") },
  opening: { geometry: fields("position", "width", "height"), placement: fields("placement", "partition", "hostId", "offset"), assembly_type: fields("openingType", "typeId", "classId"), modeled_requirements: fields("values") },
  "architecture.roof": { geometry: fields("outline", "thicknessMm", "form", "slope"), placement: fields("levelId", "baseOffsetMm", "placement", "partition"), assembly_type: fields("typeId", "classId"), modeled_requirements: fields("values") },
  beam: { geometry: fields("start", "end"), placement: fields("placement", "partition"), assembly_type: fields("typeId", "classId", "sectionName"), modeled_requirements: fields("values") },
  column: { geometry: fields("position", "height", "size"), placement: fields("placement", "partition"), assembly_type: fields("typeId", "classId", "material"), modeled_requirements: fields("values") },
  component: { geometry: fields("position", "rotationDeg", "size"), placement: fields("placement", "partition"), assembly_type: fields("typeId", "classId", "typeName", "category"), modeled_requirements: fields("values") },
  element_type: { assembly_type: fields("name", "forKinds", "classId", "values") },
  part_type: { assembly_type: fields("definition") },
  part: { geometry: fields("clearances", "positionId", "mount"), placement: fields("position", "rotationDeg", "levelId", "offsetMm", "host", "curbMm", "planeId", "planned"), assembly_type: fields("typeId", "classId"), modeled_requirements: fields("values"), service_interface: fields("links", "served", "feeds", "intakes") },
  run_segment: { geometry: fields("start", "end", "size", "flex", "insulation"), placement: fields("levelId", "partition"), service_interface: fields("systemId", "domain", "links", "branches") },
  run_fitting: { geometry: fields("position", "fittingType", "params"), placement: fields("levelId", "partition"), service_interface: fields("systemId", "domain", "ports", "host") },
  service_link: { service_interface: fields("adapter", "trade", "role", "source", "members", "realizedBy", "design", "electrical") },
  site: { reference_frame: fields("basePoint", "basePointShared", "surveyPoint", "crs", "trueNorthDeg", "workingAngleDeg") },
  level: { reference_frame: fields("elevationMm", "name", "buildingStory") },
};

function delta(id: string, a: BimElement | null | undefined, b: BimElement | null | undefined): Delta {
  const row = { elementId: id, beforeKind: a?.kind ?? null, afterKind: b?.kind ?? null };
  if (a === undefined || b === undefined) return { ...row, state: "unread", changed: [] };
  if ((a && a.id !== id) || (b && b.id !== id) || (a && b && (a.kind !== b.kind || a.version > b.version))) {
    return { ...row, state: "ambiguous", changed: [] };
  }
  const kind = b?.kind ?? a?.kind;
  if (kind && !Object.hasOwn(PROJECTED, kind)) return { ...row, state: "unsupported", changed: [] };
  if (!a || !b || !kind) return { ...row, state: !a && b ? "added" : a && !b ? "removed" : "absent_both", changed: [] };
  const read = (el: BimElement, name: string) => Object.hasOwn(el, name) ? (el as unknown as Readonly<Record<string, unknown>>)[name] : null;
  const changed = (Object.entries(PROJECTED[kind]!) as [ChangedField, readonly string[]][])
    .filter(([, keys]) => keys.some((name) => canonicalJson(read(a, name) ?? null) !== canonicalJson(read(b, name) ?? null)))
    .map(([field]) => field);
  if (changed.length && a.version === b.version) return { ...row, state: "ambiguous", changed: [] };
  return { ...row, state: changed.length ? "changed" : "unchanged", changed };
}

/** Builds the review receipt using authorized existing readers. No mutation requests or cross-model publication. */
export async function readDesignVariantReview(
  base: Reader, participants: ReadonlyMap<string, Reader>, spec: DesignVariantReviewSpec,
): Promise<DesignVariantReview> {
  const root = { schema: "design-variant-review/1" as const, purpose: "review_only" as const, modelId: spec.baseModelId, frozenBase: spec.frozenBase };
  const stop = (reason: string): DesignVariantReview => ({ ...root, state: "not_reviewed", reason });
  const problem = scopeProblem(spec);
  if (problem) return stop(problem);
  const exact = (reader: Reader, id: string) => reader.confirmedModel()?.modelId === id;
  if (!exact(base, spec.baseModelId)) return stop("Connect to the exact base model to verify its saved version and branches.");
  try {
    const [versions, branches] = await Promise.all([base.request({ type: "version_list" }), base.request({ type: "branch_list" })]);
    if (!exact(base, spec.baseModelId) || versions.type !== "versions" || branches.type !== "branches" ||
      !versionByPin(versions.versions, spec.baseModelId, spec.frozenBase, versions.head)) {
      return stop("Could not verify the exact saved base and its branch registration.");
    }
    const ids = [...spec.elementIds];
    const reference = await base.request({ type: "state_at", revision: spec.frozenBase.revision, ids });
    if (!exact(base, spec.baseModelId) || reference.type !== "state_at_result" || reference.revision !== spec.frozenBase.revision) {
      return stop("The base history did not return the frozen revision requested.");
    }
    const variants = await Promise.all(spec.variants.map(async (v): Promise<VariantResult> => {
      const { branchId, title, requirements, openAssumptions, reviewRoles } = v;
      const context = { branchId, title, requirements, openAssumptions, reviewRoles };
      const unavailable = (reason: string): VariantResult => ({ ...context, state: "not_reviewed", reason });
      const modelId = branchModelId(spec.baseModelId, branchId);
      const match = branches.branches.filter((b) => b.branchId === branchId && b.modelId === modelId && b.baseModelId === spec.baseModelId);
      const branch = match.length === 1 ? match[0] : undefined;
      if (!branch || branch.baseRevision !== spec.frozenBase.revision) return unavailable("This branch does not have the requested frozen base.");
      const reader = participants.get(modelId);
      if (!reader || !exact(reader, modelId)) return unavailable("Connect an authorized reader to this exact branch.");
      try {
        const registered = await reader.request({ type: "version_list" });
        if (!exact(reader, modelId) || registered.type !== "versions" || !versionByPin(registered.versions, modelId, v.saved, registered.head)) {
          return unavailable("Choose the exact saved branch revision to compare.");
        }
        const snapshot = await reader.request({ type: "state_at", revision: v.saved.revision, ids });
        if (!exact(reader, modelId) || snapshot.type !== "state_at_result" || snapshot.revision !== v.saved.revision) {
          return unavailable("The branch history did not return the saved revision requested.");
        }
        const get = (elements: typeof snapshot.elements, id: string) => Object.hasOwn(elements, id) ? elements[id] : undefined;
        const deltas = ids.map((id) => delta(id, get(reference.elements, id), get(snapshot.elements, id)));
        const byId = new Map(deltas.map((d) => [d.elementId, d]));
        const interfaces = spec.interfaces.map((i) => {
          const affectedIds = i.elementIds.filter((id) => byId.get(id)?.state !== "unchanged");
          const unresolved = i.elementIds.some((id) => ["unread", "ambiguous", "unsupported", "absent_both"].includes(byId.get(id)?.state ?? "unread"));
          return { ...i, affectedIds, state: unresolved ? "unresolved" as const : affectedIds.length ? "changed_in_scope" as const : "unchanged_in_scope" as const };
        });
        return { ...context, state: "compared", modelId, saved: v.saved, branchState: branch.state, deltas, interfaces };
      } catch {
        return unavailable("Could not read the selected branch's saved history.");
      }
    }));
    return exact(base, spec.baseModelId) ? { ...root, state: "review_packet", variants } : stop("The base connection changed during the review.");
  } catch {
    return stop("Could not read the frozen base model history.");
  }
}
