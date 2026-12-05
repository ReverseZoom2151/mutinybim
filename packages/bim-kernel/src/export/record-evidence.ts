/** The optional IFC report stays small even when the file contains a large model. */
export const MAX_EXPORT_RECORD_EVIDENCE_IDS = 32;

export function exportRecordEvidenceIds(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) || value.length === 0 || value.length > MAX_EXPORT_RECORD_EVIDENCE_IDS ||
    [...value].some((id: unknown) => typeof id !== "string" || id.trim() !== id || !id || id.length > 200)
  ) {
    throw new Error("IFC record evidence needs 1 to 32 exact record IDs, at most 200 characters each.");
  }
  return [...new Set<string>(value)];
}

export type ExportRecordEvidenceRow =
  | { readonly id: string; readonly state: "checked"; readonly globalId: string }
  | { readonly id: string; readonly state: "not_checked" | "not_found" | "not_read" | "unsupported"; readonly reason: string };

/** Evidence of a record's own output identifier, not schema, geometry, property or relationship fidelity. */
export interface ExportRecordEvidence {
  readonly schema: "mutinybim.ifc-record-emission/1";
  readonly modelId: string;
  readonly revision: number;
  readonly otherRecords: "not_checked";
  readonly rows: readonly ExportRecordEvidenceRow[];
}
