// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest, type Command, type InputRef, type ModelState } from "@permitzip/bim-kernel";
import type { RowSet, RowSetColumn, ScheduleSession } from "@permitzip/bim-kernel/schedules";
import { findUnit, measure, type Measure } from "@permitzip/bim-units";

type Scalar = number | string | boolean;
type DocumentEvidenceAnchor = NonNullable<InputRef["evidence"]>;
export interface ScheduleEvidenceMapping {
  readonly rowKey: string;
  readonly columnId: string;
  readonly determinationId: string;
  readonly inputKey: string;
  /** From a fresh read of the original project asset, not the saved record's declared hash. */
  readonly observed: { readonly assetRef: string; readonly digest: string; readonly page: number };
}
export interface MappedScheduleEvidenceSpec {
  /** Exact native model revision observed in review. */
  readonly expectedRevision: number;
  /** Only the reviewed rows. There is no implicit match by heading or row label. */
  readonly mappings: readonly ScheduleEvidenceMapping[];
  /** Leave out for a read-only staging receipt. To propose edits, pass the reviewed receipt digest. */
  readonly confirm?: string;
}

export interface MappedScheduleEvidenceRow {
  readonly rowKey: string;
  readonly elementId: string;
  readonly columnId: string;
  readonly heading: string;
  readonly priorValue: Scalar | null;
  readonly typedValue: Measure | string | boolean;
  readonly source: { readonly determinationId: string; readonly inputKey: string; readonly value: Scalar;
    readonly unit?: string; readonly evidence: DocumentEvidenceAnchor };
}
export interface MappedScheduleEvidenceReceipt {
  readonly format: "mutiny.mapped-schedule-evidence/v1";
  readonly modelId: string;
  readonly revision: number;
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly selected: readonly MappedScheduleEvidenceRow[];
  readonly digest: string;
}
export type MappedScheduleEvidenceResult = {
  readonly status: "withheld"; readonly reason: string;
} | {
  readonly status: "staged" | "proposed"; readonly receipt: MappedScheduleEvidenceReceipt;
};
type Planned = { readonly result: MappedScheduleEvidenceResult; readonly commands: readonly Command[] };
const withheld = (reason: string): Planned => ({ result: { status: "withheld", reason }, commands: [] });
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 160 && v.trim() === v;

function typedValue(value: Scalar | undefined, unit: string | undefined, col: RowSetColumn): Measure | string | boolean | null {
  if (col.valueType === "quantity") {
    if (typeof value !== "number" || !Number.isFinite(value) || !unit || !col.quantityKind) return null;
    const sourceUnit = findUnit(unit, col.quantityKind);
    if (!sourceUnit) return null;
    const parsed = measure(col.quantityKind, value, sourceUnit);
    return Number.isFinite(parsed.value) ? parsed : null;
  }
  if (unit !== undefined) return null;
  if (col.valueType === "boolean") return typeof value === "boolean" ? value : null;
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  if (col.valueType === "choice" && (!col.choices || !col.choices.includes(value))) return null;
  return value;
}

function previous(table: RowSet, column: string, row: number): Scalar | null {
  const values = table.values.get(column);
  if (!values) return null;
  const v = values.values[row];
  if (values.type === "boolean") return v === 1 ? true : v === 0 ? false : null;
  return v == null || (typeof v === "number" && !Number.isFinite(v)) ? null : v;
}

export function prepareMappedScheduleEvidence(
  model: ModelState, scheduleId: string, scheduleName: string, session: ScheduleSession, spec: MappedScheduleEvidenceSpec,
): Planned {
  if (!spec || !Number.isSafeInteger(spec.expectedRevision) || spec.expectedRevision !== model.revision)
    return withheld("The saved model revision changed. Read the schedule and originals again.");
  if (!Array.isArray(spec.mappings) || spec.mappings.length === 0 || spec.mappings.length > 16)
    return withheld("Choose 1 to 16 explicit source-to-cell mappings.");
  if (spec.confirm !== undefined && !/^sha256:[a-f0-9]{64}$/u.test(spec.confirm))
    return withheld("Use the exact staging receipt digest to confirm.");
  const def = session.definition;
  if (def.presentation.kind !== "list" || !def.itemize || def.source.kind !== "classes" || def.source.scope?.links)
    return withheld("Choose an itemized local native list schedule.");
  const table = session.rows();
  const byColumn = new Map(table.columns.map((column) => [column.id, column]));
  const byRow = new Map(table.rowKeys.map((key, index) => [key, index]));
  const used = new Set<string>(), usedSources = new Set<string>();
  const selected: MappedScheduleEvidenceRow[] = [], commands: Command[] = [];
  for (const [i, m] of spec.mappings.entries()) {
    const fail = (reason: string) => withheld("Mapping " + (i + 1) + ": " + reason);
    if (!m || ![m.rowKey, m.columnId, m.determinationId, m.inputKey, m.observed?.assetRef].every(id) ||
        !/^sha256:[a-f0-9]{64}$/u.test(m.observed?.digest) || !Number.isSafeInteger(m.observed?.page) || m.observed.page < 1)
      return fail("Name an exact source input, freshly observed PDF page, saved row and column ID.");
    const rowIndex = byRow.get(m.rowKey);
    const col = byColumn.get(m.columnId);
    if (!col || (col.kind !== "field" && col.kind !== "parameter") || col.writer?.scope !== "instance")
      return fail("This column is computed, locked, a whole type, or missing. Pick a writable instance field.");
    const elementId = rowIndex === undefined ? undefined : table.elementIds[rowIndex];
    if (rowIndex === undefined || !elementId || (table.rowElementIds?.[rowIndex]?.length ?? 1) !== 1 || used.has(elementId))
      return fail("Choose exactly one current row for each different model instance.");
    const sourceKey = JSON.stringify([m.determinationId, m.inputKey]);
    if (usedSources.has(sourceKey)) return fail("Map each cited source input only once.");
    const record = Object.hasOwn(model.elements, m.determinationId) ? model.elements[m.determinationId] : undefined;
    if (record?.kind !== "determination" || record.determination.status !== "recorded")
      return fail("Read the current recorded Storybook decision, not a draft or superseded source.");
    const matches = record.determination.inputs.filter((input) => input.key === m.inputKey);
    const input = matches[0], e = input?.evidence;
    if (matches.length !== 1 || !input || !e || e.reading !== "direct" || e.locator.kind !== "pdf_page" || !e.locator.region ||
        e.assetRef !== m.observed.assetRef || e.digest !== m.observed.digest || e.locator.page !== m.observed.page)
      return fail("Reopen the original PDF and verify the exact accepted page and cited table cell. The saved source, page or direct citation did not match.");
    const value = typedValue(input.value, input.unit, col);
    if (value === null || input.value === undefined)
      return fail("The cited value is blank or does not carry the instance field's type and unit.");
    const planned = session.planEdit({ rowKey: m.rowKey, columnId: col.id, value: typeof value === "object" ? value.value : value });
    if (!planned.ok) return fail(planned.reason);
    if (planned.scope !== "instance" || planned.confirm || planned.affectedElementIds.length !== 1 || planned.affectedElementIds[0] !== elementId)
      return fail("The field writer would change more than the chosen instance.");
    selected.push({ rowKey: m.rowKey, elementId, columnId: col.id, heading: col.heading, priorValue: previous(table, col.id, rowIndex),
      typedValue: value, source: { determinationId: m.determinationId, inputKey: m.inputKey, value: input.value,
        ...(input.unit === undefined ? {} : { unit: input.unit }), evidence: e } });
    used.add(elementId);
    usedSources.add(sourceKey);
    commands.push(...planned.commands);
  }
  const body = { format: "mutiny.mapped-schedule-evidence/v1" as const, modelId: model.modelId, revision: model.revision,
    scheduleId, scheduleName, selected };
  const receipt = { ...body, digest: payloadDigest(canonicalBytes(body)) };
  if (spec.confirm !== undefined && spec.confirm !== receipt.digest)
    return withheld("The mapping, cited value or destination changed. Review the current staging receipt before proposing edits.");
  return { result: { status: spec.confirm === undefined ? "staged" : "proposed", receipt }, commands: spec.confirm === undefined ? [] : commands };
}
