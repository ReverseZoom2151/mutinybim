import { ratingSourceOf } from "@permitzip/bim-kernel/rated-routes";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue } from "./handoff-evidence";

type AssemblyRole = "wall" | "roof" | "penetration" | "glazing" | "structural_protection" | "assembly_join";
type FirePerformance =
  | { readonly kind: "resistance"; readonly duration: Measure; readonly criteria: string }
  | { readonly kind: "reaction_to_fire"; readonly classification: string; readonly system: string };
type RecordedFirePerformance =
  | { readonly kind: "resistance"; readonly duration: HandoffValue<"time">; readonly criteria: string }
  | Extract<FirePerformance, { kind: "reaction_to_fire" }>;

export interface AssemblyFireEvidenceRow {
  readonly id: string;
  readonly role: AssemblyRole;
  /** Model members of the exact assembly, not merely the catalog products. */
  readonly participants: readonly string[];
  readonly requirement?: { readonly performance: FirePerformance; readonly basis: HandoffSourcePin };
  readonly declaration?: { readonly performance: FirePerformance; readonly assemblyReference: string };
  readonly evidence?: readonly {
    readonly source: HandoffSourcePin;
    readonly coverage: "assembly" | "product_only";
    readonly assemblyReference: string;
    readonly performanceKind: FirePerformance["kind"];
  }[];
}

export interface AssemblyFireEvidenceSpec {
  readonly expected?: HandoffSnapshot;
  readonly rows: readonly AssemblyFireEvidenceRow[];
}

export interface AssemblyFireEvidenceReport {
  readonly schema: "assembly-fire-evidence/1";
  readonly purpose: "evidence_review_only";
  readonly snapshot: HandoffSnapshot;
  readonly rows: readonly {
    readonly id: string;
    readonly role: AssemblyRole;
    readonly participants: readonly {
      readonly id: string;
      readonly kind: string | null;
      readonly modeledResistance: { readonly duration: HandoffValue<"time">; readonly source: "instance" | "type"; readonly typeId?: string } | null;
    }[];
    readonly requirement: { readonly performance: RecordedFirePerformance | null; readonly basis: HandoffSourceReceipt } | null;
    readonly declaration: { readonly performance: RecordedFirePerformance | null; readonly assemblyReference: string } | null;
    readonly evidence: readonly (Omit<NonNullable<AssemblyFireEvidenceRow["evidence"]>[number], "source"> & { readonly source: HandoffSourceReceipt })[];
    readonly state: "unverified" | "ready_for_review";
    readonly unresolved: readonly string[];
  }[];
}

const ROLES = new Set<AssemblyRole>(["wall", "roof", "penetration", "glazing", "structural_protection", "assembly_join"]);

function performanceOf(performance: FirePerformance): RecordedFirePerformance | null {
  if (performance.kind === "resistance") {
    const duration = handoffValue(performance.duration, "time", "min");
    const criteria = performance.criteria.trim();
    return duration && duration.value > 0 && criteria ? { kind: "resistance", duration, criteria } : null;
  }
  if (performance.kind === "reaction_to_fire" && performance.classification.trim() && performance.system.trim()) {
    return { kind: "reaction_to_fire", classification: performance.classification.trim(), system: performance.system.trim() };
  }
  return null;
}

/** Separate documentary evidence, a declared classification and the project requirement. */
export function assemblyFireEvidence(ctx: ScriptContext, spec: AssemblyFireEvidenceSpec): AssemblyFireEvidenceReport {
  if (!spec.rows.length || spec.rows.length > 30) throw new ScriptRunError("Give one to 30 identified assemblies for fire evidence review.");
  const keys = new Set<string>();
  return savedHandoff(ctx, "checks.assemblyFireEvidence", spec.expected, (model) => {
    const rows = spec.rows.map((row) => {
      if (!row.id.trim() || keys.has(row.id) || !ROLES.has(row.role)) throw new ScriptRunError("Give each assembly a unique ID and a supported assembly role.");
      keys.add(row.id);
      if (row.participants.length > 8 || new Set(row.participants).size !== row.participants.length || (row.evidence?.length ?? 0) > 6) {
        throw new ScriptRunError(`Assembly "${row.id}" needs at most eight unique element IDs and six evidence references.`);
      }
      const participants = row.participants.map((id) => {
        const el = model.elements[id];
        const typeId = el && "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
        const rating = el ? ratingSourceOf(model.elements, el, "fire_resistance") : null;
        const duration = rating?.value !== null && rating?.value !== undefined && rating.value > 0
          ? handoffValue(measure("time", rating.value, "h"), "time", "min") : undefined;
        const modeledResistance = rating && duration ? {
          duration, source: rating.ownKeys.length ? "instance" as const : "type" as const, ...(typeId ? { typeId } : {}),
        } : null;
        return { id, kind: el?.kind ?? null, modeledResistance };
      });
      const evidence = (row.evidence ?? []).map(({ source, ...ref }) => ({ ...ref, source: handoffSource(model, source) }));
      const requirement = row.requirement ? {
        performance: performanceOf(row.requirement.performance), basis: handoffSource(model, row.requirement.basis),
      } : null;
      const declaration = row.declaration ? {
        performance: performanceOf(row.declaration.performance), assemblyReference: row.declaration.assemblyReference.trim(),
      } : null;
      const unresolved: string[] = [];
      const minimum = row.role === "assembly_join" || row.role === "penetration" ? 2 : 1;
      if (participants.length < minimum || participants.some((el) => !el.kind)) unresolved.push("Read every model member of the assembly.");
      const needsKind = row.role === "wall" ? "wall" : row.role === "roof" ? "architecture.roof" : row.role === "glazing" ? "opening" : null;
      if (needsKind && !participants.some((el) => el.kind === needsKind)) unresolved.push(`The ${row.role} row does not include its modeled assembly member.`);
      if (!requirement?.performance || requirement.basis.status !== "pinned") unresolved.push("The stated project requirement needs a matching saved source pin and performance.");
      if (!declaration?.performance || !declaration.assemblyReference) unresolved.push("The declared assembly performance or assembly reference is missing.");
      if (requirement?.performance && declaration?.performance && requirement.performance.kind !== declaration.performance.kind) {
        unresolved.push("Resistance and reaction to fire are different measures. Read evidence for the stated requirement.");
      }
      if (requirement?.performance?.kind === "resistance" && declaration?.performance?.kind === "resistance") {
        if (requirement.performance.criteria !== declaration.performance.criteria) {
          unresolved.push("The stated and declared resistance criteria differ. No equivalence was assumed.");
        } else if (declaration.performance.duration.value < requirement.performance.duration.value) {
          unresolved.push("The declared time is shorter than the stated requirement.");
        }
      }
      if (requirement?.performance?.kind === "reaction_to_fire" && declaration?.performance?.kind === "reaction_to_fire"
        && (requirement.performance.system !== declaration.performance.system || requirement.performance.classification !== declaration.performance.classification)) {
        unresolved.push("The stated and declared reaction classifications differ. No equivalence was assumed.");
      }
      if (!evidence.some((item) => item.source.status === "pinned" && item.coverage === "assembly"
        && item.assemblyReference.trim() === declaration?.assemblyReference && item.performanceKind === declaration?.performance?.kind)) {
        unresolved.push("No matching pinned evidence for the whole assembly. Product-only evidence does not establish assembly performance.");
      }
      return { id: row.id, role: row.role, participants, requirement, declaration, evidence,
        state: unresolved.length ? "unverified" as const : "ready_for_review" as const, unresolved };
    });
    return { schema: "assembly-fire-evidence/1", purpose: "evidence_review_only", snapshot: { modelId: model.modelId, revision: model.revision }, rows };
  });
}
