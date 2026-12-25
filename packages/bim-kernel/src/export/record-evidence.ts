/** The optional IFC report stays small even when the file contains a large model. */
export const MAX_EXPORT_RECORD_EVIDENCE_IDS = 32;

const isExactRecordId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.trim() === id && id.length <= 200;

export function exportRecordEvidenceIds(value: unknown): readonly string[] {
  const ids: readonly unknown[] = Array.isArray(value) ? (value as readonly unknown[]) : [];
  if (ids.length === 0 || ids.length > MAX_EXPORT_RECORD_EVIDENCE_IDS || !ids.every(isExactRecordId)) {
    throw new Error("IFC record evidence needs 1 to 32 exact record IDs, at most 200 characters each.");
  }
  return [...new Set<string>(ids)];
}

export type ExportRecordEvidenceRow =
  | { readonly id: string; readonly state: "checked"; readonly globalId: string }
  | { readonly id: string; readonly state: "not_checked" | "not_found" | "not_read" | "unsupported"; readonly reason: string };

/** Evidence of a record's own output identifier, not schema, geometry, property or relationship fidelity. */
export interface ExportRecordEvidence {
  readonly modelId: string;
  readonly revision: number;
  /** One row per requested ID, in request order. Records not named are not reported. */
  readonly rows: readonly ExportRecordEvidenceRow[];
}
