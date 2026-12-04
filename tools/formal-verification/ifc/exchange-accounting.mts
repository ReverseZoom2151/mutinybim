import type { StepFile } from "@permitzip/bim-ifc";
import { IMPORT_OBJECT_EVIDENCE_PER_OUTCOME, type IfcImportPlan, type ImportObjectEvidence, type ImportSetAside,
  type ImportSource, type ModelState } from "@permitzip/bim-kernel";
import { guid, ROOT_LABELS } from "./exchange-semantics.mts";

type Outcome = "converted" | "linked" | "unreadable" | "refused" | "unaccounted";
type Row = { readonly sourceId: string; readonly entity: string; readonly outcome: Outcome; readonly elementId?: string };

function index<T>(values: readonly T[], key: (value: T) => string): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of values) {
    const id = key(value);
    if (result.has(id)) throw new Error("Duplicate object evidence for " + id);
    result.set(id, value);
  }
  return result;
}

/** Raw occurrence inventory reconciled to reader, planner and landed branch, independent of receipt truncation. */
export function accountImport(input: {
  readonly file: StepFile;
  readonly source: ImportSource;
  readonly plan: IfcImportPlan;
  readonly landed: ModelState;
  readonly refused: readonly ImportSetAside[];
  readonly receipt?: ImportObjectEvidence;
}) {
  const { file, source, plan, landed, refused, receipt } = input;
  const raw = index([...file.entities.values()].flatMap((row) => {
    const entity = ROOT_LABELS.get(row.type);
    return entity ? [{ sourceId: guid(row), entity }] : [];
  }), (row) => row.sourceId);
  if (!raw.size) throw new Error("No in-scope IFC occurrences to account for");
  const read = index(source.products.filter((row) => raw.has(row.sourceId)), (row) => row.sourceId);
  const unreadDetails = index(source.unreadableObjects ?? [], (row) => row.sourceId);
  const knownRefusals = index(refused, (row) => row.id);
  const shown = index(receipt?.rows ?? [], (row) => row.sourceId);
  const issue: string[] = [];
  const missingByClass = new Map<string, number>();
  const filedUnreadableByClass = new Map<string, number>();
  for (const { sourceId, entity } of raw.values()) {
    if (!read.has(sourceId)) missingByClass.set(entity, (missingByClass.get(entity) ?? 0) + 1);
  }
  for (const entry of source.unreadable) {
    filedUnreadableByClass.set(entry.entity, (filedUnreadableByClass.get(entry.entity) ?? 0) + entry.count);
  }
  for (const entity of ROOT_LABELS.values()) {
    if ((missingByClass.get(entity) ?? 0) !== (filedUnreadableByClass.get(entity) ?? 0)) {
      issue.push("Reader aggregate does not account for " + entity + " missing from successful reads");
    }
  }

  function result(candidate: { readonly sourceId: string; readonly entity: string }): Row {
    const { sourceId, entity } = candidate;
    const product = read.get(sourceId);
    const unreadable = unreadDetails.get(sourceId);
    const elementId = plan.converted.get(sourceId);
    if ((product && (product.entity !== entity || unreadable)) || (!product && elementId)) {
      return { ...candidate, outcome: "unaccounted" };
    }
    if (!product) {
      // If the capped detail row isn't present, the complete raw inventory and
      // complete successful-read inventory must reconcile to the reader's
      // aggregate for that class. A missing receipt row alone says nothing.
      const reconciles = (missingByClass.get(entity) ?? 0) === (filedUnreadableByClass.get(entity) ?? 0);
      return { ...candidate, outcome: reconciles && (!unreadable || unreadable.entity === entity) ? "unreadable" : "unaccounted" };
    }
    if (!elementId) return { ...candidate, outcome: "linked" };
    const native = landed.elements[elementId];
    const nativeGuid = native && "provenance" in native ? native.provenance?.ifcGlobalId : undefined;
    if (nativeGuid === sourceId && !knownRefusals.has(elementId)) return { ...candidate, outcome: "converted", elementId };
    if (nativeGuid !== sourceId && knownRefusals.has(elementId)) return { ...candidate, outcome: "refused", elementId };
    return { ...candidate, outcome: "unaccounted", elementId };
  }

  const rows = [...raw.values()].map(result).map((row) => {
    const visible = shown.get(row.sourceId);
    const receiptStatus = visible ? "listed" : receipt ? "not-listed" : "no-receipt";
    if (visible && (visible.entity !== row.entity ||
      visible.outcome !== (row.outcome === "refused" ? "linked" : row.outcome) ||
      (visible.outcome === "converted" && visible.elementId !== row.elementId))) {
      issue.push("Receipt contradicts import outcome for " + row.sourceId);
    }
    if (row.outcome === "unaccounted") issue.push("Unaccounted IFC occurrence " + row.sourceId);
    return { ...row, receiptStatus };
  }).sort((a, b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0);

  const fullReaderTotal = source.products.length + source.unreadable.reduce((total, entry) => total + entry.count, 0);
  if (receipt) {
    if (receipt.total !== fullReaderTotal || receipt.total < raw.size || receipt.rows.length > receipt.total) issue.push("Receipt total contradicts reader inventory");
    // All candidate classes are covered in the synthetic cap fixture. When
    // extra classes participate, their rows can consume the bound instead.
    if (fullReaderTotal === raw.size) {
      const expected = new Map<string, number>();
      for (const row of rows) {
        const outcome = row.outcome === "refused" ? "linked" : row.outcome;
        expected.set(outcome, (expected.get(outcome) ?? 0) + 1);
      }
      for (const outcome of ["converted", "linked", "unreadable"] as const) {
        const total = expected.get(outcome) ?? 0;
        // A landing refusal can move a previously capped converted row into
        // linked. The authority may have omitted it before landing, so only
        // force coverage when the original candidate outcomes all fit.
        const candidateCountsFit = (plan.objectEvidence?.rows.length ?? -1) === fullReaderTotal;
        const actual = receipt.rows.filter((row) => row.outcome === outcome).length;
        if (actual > Math.min(total, IMPORT_OBJECT_EVIDENCE_PER_OUTCOME) || ((candidateCountsFit || !knownRefusals.size) && actual !== Math.min(total, IMPORT_OBJECT_EVIDENCE_PER_OUTCOME))) {
          issue.push("Unexpected displayed " + outcome + " count");
        }
      }
      if ([...shown.keys()].some((id) => !raw.has(id))) issue.push("Receipt includes an object outside the complete raw inventory");
    }
  }
  const counts: Record<Outcome, number> = { converted: 0, linked: 0, unreadable: 0, refused: 0, unaccounted: 0 };
  for (const row of rows) counts[row.outcome]++;
  return { scope: [...ROOT_LABELS.values()], counts, rows, readerCandidatesAllClasses: fullReaderTotal,
    receipt: receipt ? { total: receipt.total, listed: shown.size, omitted: receipt.total - shown.size } : null,
    issues: issue, complete: issue.length === 0 };
}
