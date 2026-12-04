// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import type { IdentityProviderRegistry } from "../authorship/registry";
import type { AuthorRef, SignatureEnvelope } from "../authorship/types";
import { coordinationValueAgreement, copyCoordinationSourceRef, exactCoordinationSource, type CoordinationSource, type CoordinationSourceRef,
  type ReconciledValue, type SourceReconciliation } from "./source-reconciliation";

export interface DesignFactKey {
  readonly subjectKind: string;
  readonly subjectId: string | null;
  readonly key: string;
}

export const DESIGN_ARTIFACT_KINDS = ["drawing", "schedule", "specification", "estimate", "model"] as const;
export type DesignArtifactKind = typeof DESIGN_ARTIFACT_KINDS[number];
export interface DesignArtifactRef { readonly kind: DesignArtifactKind; readonly ref: CoordinationSourceRef }
export interface DesignFactSelection {
  readonly fact: DesignFactKey;
  readonly affected: readonly DesignArtifactRef[];
  /** A reviewed detailed source stating removal. An absent detailed fact does not prove a removal. */
  readonly deletion?: CoordinationSourceRef;
}

type FactValue = ReconciledValue;
type FactContext = {
  readonly id: string;
  readonly fact: DesignFactKey;
  readonly feasibility: readonly FactValue[];
  readonly detailed: readonly FactValue[];
  readonly affected: readonly DesignArtifactRef[];
  readonly deletion?: CoordinationSourceRef;
};
export type DesignVarianceRow = FactContext & (
  | { readonly state: "added" | "changed" | "deleted" | "unchanged" }
  | { readonly state: "unresolved"; readonly reason: "conflicting_values" | "incompatible_units" | "missing_detail" | "conflicting_deletion" | "draft_evidence" }
);

type ReconciliationPin = Pick<SourceReconciliation, "modelId" | "modelRevision" | "digest">;
export interface DesignVarianceRegister {
  readonly schema: "design-variance-register/v1";
  readonly feasibility: ReconciliationPin;
  readonly detailed: ReconciliationPin;
  readonly discipline: string;
  readonly rows: readonly DesignVarianceRow[];
  readonly digest: string;
}

const useful = (s: unknown, max = 200): s is string => typeof s === "string" && s.length > 0 && s.length <= max &&
  s.trim() === s && !/\p{Cc}/u.test(s);
const requireValid = (test: unknown, message: string): void => { if (!test) throw new Error(message); };
const cmp = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const factKey = (f: DesignFactKey): DesignFactKey => {
  requireValid(useful(f.subjectKind) && (f.subjectId === null || useful(f.subjectId)) && useful(f.key), "Select a fact by native subject kind, id and key.");
  return { subjectKind: f.subjectKind, subjectId: f.subjectId, key: f.key };
};
const factId = (f: DesignFactKey): string => JSON.stringify([f.subjectKind, f.subjectId, f.key]);
const pin = ({ modelId, modelRevision, digest }: SourceReconciliation): ReconciliationPin => ({ modelId, modelRevision, digest });

function mayRead(source: CoordinationSourceRef, available: readonly CoordinationSource[]): CoordinationSourceRef {
  const ref = copyCoordinationSourceRef(source);
  const hits = available.filter((entry) => exactCoordinationSource(entry, ref));
  requireValid(hits.length === 1 && hits[0]?.classification === "coordination", "A reviewed deletion or affected artifact must match an exact, unrestricted coordination source.");
  return ref;
}

function readFacts(ledger: SourceReconciliation): Map<string, { fact: DesignFactKey; values: FactValue[] }> {
  const { digest, ...body } = ledger;
  requireValid(ledger.schema === "source-reconciliation/v1" && digest === payloadDigest(canonicalBytes(body)), "A source reconciliation no longer matches its saved digest.");
  const found = new Map<string, { fact: DesignFactKey; values: FactValue[] }>();
  for (const { decisions } of ledger.rounds) for (const d of decisions) {
    if (d.status === "superseded") continue;
    const fact = factKey(d), id = factId(fact);
    const group = found.get(id) ?? { fact, values: [] };
    const exact: FactValue = { ...fact, determinationId: d.determinationId, version: d.version,
      value: d.value, status: d.status, source: copyCoordinationSourceRef(d.source), signature: d.signature,
      ...(d.unit === undefined ? {} : { unit: d.unit }), ...(d.supersedes === undefined ? {} : { supersedes: d.supersedes }) };
    if (!group.values.some((other) => JSON.stringify(other) === JSON.stringify(exact))) group.values.push(exact);
    found.set(id, group);
  }
  for (const { values } of found.values()) values.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return found;
}

function unresolved(context: FactContext, reason: Extract<DesignVarianceRow, { state: "unresolved" }>["reason"]): DesignVarianceRow {
  return { ...context, state: "unresolved", reason };
}

function classify(context: FactContext): DesignVarianceRow {
  const { detailed, feasibility, deletion } = context;
  if (deletion && (detailed.length > 0 || !feasibility.length)) return unresolved(context, "conflicting_deletion");
  if ([...feasibility, ...detailed].some((d) => d.status !== "recorded")) return unresolved(context, "draft_evidence");
  for (const records of [feasibility, detailed]) {
    const differences = records.flatMap((first, i) => records.slice(i + 1).map((other) => coordinationValueAgreement(first, other)));
    if (differences.includes("uncomparable")) return unresolved(context, "incompatible_units");
    if (differences.includes("different")) return unresolved(context, "conflicting_values");
  }
  if (deletion) return { ...context, state: "deleted" };
  if (!detailed.length) return unresolved(context, "missing_detail");
  if (!feasibility.length) return { ...context, state: "added" };
  const compared = coordinationValueAgreement(feasibility[0]!, detailed[0]!);
  return compared === "uncomparable" ? unresolved(context, "incompatible_units") :
    { ...context, state: compared === "same" ? "unchanged" : "changed" };
}

/** A read-only view over two selected reconciliations, not a transfer of decision authority. */
export function buildDesignVarianceRegister(
  feasibility: SourceReconciliation, detailed: SourceReconciliation, discipline: string,
  reviewed: readonly DesignFactSelection[], available: readonly CoordinationSource[],
): DesignVarianceRegister {
  requireValid(useful(discipline), "Name the discipline asked to approve deviations.");
  requireValid(reviewed.length <= 200, "Select at most 200 reviewed facts.");
  const before = readFacts(feasibility), after = readFacts(detailed);
  const authored = new Map<string, DesignFactSelection>();
  for (const row of reviewed) {
    const id = factId(factKey(row.fact));
    requireValid(before.has(id) || after.has(id), "A reviewed fact must be present in at least one source reconciliation.");
    requireValid(!authored.has(id) && row.affected.length <= 32, "Select each reviewed fact once, with at most 32 affected artifacts.");
    authored.set(id, row);
  }
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort(cmp);
  const rows = ids.map((key) => {
    const f = before.get(key), d = after.get(key), selection = authored.get(key);
    const affected = (selection?.affected ?? []).map(({ kind, ref }) => {
      requireValid(DESIGN_ARTIFACT_KINDS.includes(kind), "Name a drawing, schedule, specification, estimate or model artifact.");
      return { kind, ref: mayRead(ref, available) };
    }).sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
    requireValid(affected.every((a, i) => i === 0 || JSON.stringify(a) !== JSON.stringify(affected[i - 1])), "Remove duplicate affected artifact references.");
    const deletion = selection?.deletion === undefined ? undefined : mayRead(selection.deletion, available);
    if (deletion) requireValid(detailed.rounds.some(({ evidence }) => evidence.some(({ stage, ref }) =>
      stage === "revised_drawing" && JSON.stringify(ref) === JSON.stringify(deletion))), "A deletion must cite the exact revised drawing in the detailed source reconciliation.");
    return classify({ id: payloadDigest(canonicalBytes({ kind: "design-fact/v1", key })), fact: f?.fact ?? d!.fact,
      feasibility: f?.values ?? [], detailed: d?.values ?? [], affected, ...(deletion === undefined ? {} : { deletion }) });
  });
  const register = { schema: "design-variance-register/v1" as const, feasibility: pin(feasibility), detailed: pin(detailed), discipline, rows };
  return { ...register, digest: payloadDigest(canonicalBytes(register)) };
}

export interface DesignVarianceDisposition {
  readonly rowId: string;
  readonly decision: "approve_deviation";
  readonly rationale: string;
}

/** The host supplies the register rebuilt with independently verified feasibility claims before issuing. */
export function designVarianceApprovalBytes(register: DesignVarianceRegister, disposition: DesignVarianceDisposition): Uint8Array {
  const { digest, ...body } = register;
  requireValid(digest === payloadDigest(canonicalBytes(body)), "The variance register no longer matches its reviewed digest.");
  const row = register.rows.find((entry) => entry.id === disposition.rowId);
  if (!row || row.state === "unchanged" || row.state === "unresolved") throw new Error("Select one resolved deviation, not an unchanged or unresolved fact.");
  requireValid(register.rows.flatMap((entry) => entry.feasibility).length > 0 &&
    register.rows.every((entry) => entry.feasibility.every((claim) => claim.signature === "valid" && claim.status === "recorded")),
  "Independently verify every recorded feasibility claim before approving a deviation.");
  requireValid(row.affected.length > 0 && disposition.decision === "approve_deviation" && useful(disposition.rationale, 1000),
    "Approve the exact deviation explicitly with a rationale and at least one affected artifact.");
  return canonicalBytes({ kind: "design-variance-approval/v1", register, disposition: {
    rowId: disposition.rowId, decision: disposition.decision, rationale: disposition.rationale,
  } });
}

export async function verifyDesignVarianceApproval(
  register: DesignVarianceRegister, disposition: DesignVarianceDisposition, signature: SignatureEnvelope,
  identities: Pick<IdentityProviderRegistry, "verifyEnvelope">, canApprove: (signer: AuthorRef, discipline: string) => boolean,
) {
  const bytes = designVarianceApprovalBytes(register, disposition);
  const checked = await identities.verifyEnvelope(signature, bytes);
  if (checked.status !== "valid" || !canApprove(checked.signer, register.discipline)) throw new Error("An authorized reviewer has not verified approval of this exact deviation.");
  return { schema: "design-variance-approval-receipt/v1" as const, registerDigest: register.digest, rowId: disposition.rowId,
    discipline: register.discipline, baselineDigest: register.feasibility.digest, approvalDigest: payloadDigest(bytes), signer: checked.signer };
}
