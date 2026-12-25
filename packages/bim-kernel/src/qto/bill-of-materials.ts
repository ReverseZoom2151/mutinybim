import { basisTable, BASIS_NOT_RECORDED, type BasisId } from "../basis/types";
import { readValueBasis } from "../basis/read";
import type { PartTypeDefinition } from "../parts";
import { submittalsIn } from "../submittals/records";
import type { SubmittalElement } from "../submittals/types";
import { elementsOfKind } from "../store";
import type { BimElement, ParamValue, PartTypeElement } from "../types";
import { measureElement } from "./measure";

/**
 * A bill of materials by product type (#2285): every part type with placed
 * parts, how many (by its measure rule's main quantity), the product chosen
 * for it, its cut sheet, the basis of that choice, the submittals that cover
 * it and its lead time. Nothing here guesses. A type with no manufacturer
 * reads "Generic, not selected"; a type with no lead time has none, and only
 * a lead time a person entered, with its source, can flag a type long-lead.
 *
 * The lead time is stored on the part type as three type values
 * (`withLeadTime`), so it travels with the type and every schedule can read
 * it: weeks, where the figure came from (a quote, a submittal, a call) and,
 * optionally, how far along that figure is (a value basis rung).
 */

/** Weeks from order to delivery, as a person entered it. */
export const LEAD_TIME_WEEKS_PARAM = "lead_time_weeks";
/** Where the lead time came from, in words (a quote number, a submittal, a call with the rep). */
export const LEAD_TIME_SOURCE_PARAM = "lead_time_source";
/** How far along the lead time is: a value basis rung id (`selected`, `submitted`…). Optional. */
export const LEAD_TIME_BASIS_PARAM = "lead_time_basis";

/** What a type with no manufacturer reads in a bill of materials and its schedule. */
export const GENERIC_NOT_SELECTED = "Generic, not selected";

/** The longest lead time a type takes: ten years, in weeks. */
export const LEAD_TIME_MAX_WEEKS = 520;
const SOURCE_MAX = 200;

/** A lead time to store on a part type. */
export interface LeadTimeInput {
  /** Weeks from order to delivery. More than 0, at most 520. */
  readonly weeks: number;
  /** Where the figure came from. Required: a lead time with no source is refused. */
  readonly source: string;
  /** How far along the figure is: a value basis rung id (`rule_of_thumb`, `selected`, `submitted`…). Absent: not recorded. */
  readonly basis?: BasisId;
}

/** A rung as a reader shows it. */
export interface BillBasis {
  readonly maturity: BasisId;
  readonly label: string;
}

/** A type's lead time as read back. */
export interface BillLeadTime {
  readonly weeks: number;
  readonly source: string;
  /** Null when the person gave none: print "not recorded". */
  readonly basis: BillBasis | null;
}

/** A submittal that covers a type: offered for one of its placed parts, or for the type itself. */
export interface BillSubmittal {
  readonly id: string;
  readonly title: string;
  readonly revision: string;
  /** The overall review state (`pending`, `approved_as_noted`…). */
  readonly state: string;
}

/** One product type in the bill. */
export interface BillOfMaterialsRow {
  readonly typeId: string;
  readonly family: string;
  readonly typeName: string;
  /** `family: type`, as people read it. */
  readonly label: string;
  /** How much: the type's measure rule's main quantity, summed over its placed parts (parts count each). */
  readonly quantity: number;
  /** The quantity's measure key (`qto.count`), unit (`ea`) and words. */
  readonly measure: { readonly key: string; readonly unit: string; readonly label: string };
  readonly partIds: readonly string[];
  /** True when the type names a manufacturer. */
  readonly selected: boolean;
  readonly manufacturer: string | null;
  readonly model: string | null;
  /** `manufacturer model`, or "Generic, not selected". Never blank. */
  readonly product: string;
  /** The literature reference (`cut_sheet`): a URL or a document reference. Null when there is none. */
  readonly cutSheet: string | null;
  /** The basis of the selection (the manufacturer value's, else the type's). Null: not recorded. */
  readonly basis: BillBasis | null;
  readonly leadTime: BillLeadTime | null;
  /** True only when a lead time a person entered, with its source, is over the threshold given. */
  readonly longLead: boolean;
  readonly submittals: readonly BillSubmittal[];
}

export interface BillOfMaterialsProblem {
  readonly typeId: string;
  readonly message: string;
}

export interface BillOfMaterials {
  readonly rows: readonly BillOfMaterialsRow[];
  /** Type ids with no manufacturer. */
  readonly notSelected: readonly string[];
  /** The threshold used, weeks; null when none was given (nothing is flagged). */
  readonly longLeadOverWeeks: number | null;
  /** Stored values the bill could not use, with the reason (a lead time with no source). */
  readonly problems: readonly BillOfMaterialsProblem[];
}

export interface BillOfMaterialsOptions {
  /** Flag a type long-lead when its lead time is over this many weeks. Absent: nothing is flagged. */
  readonly longLeadOverWeeks?: number;
  /** Only these families (case-insensitive). Absent: every part type with placed parts. */
  readonly families?: readonly string[];
}

const text = (v: ParamValue | undefined): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);

function rung(id: string | null): BillBasis | null {
  if (id === null) return null;
  const row = basisTable().row(id);
  return row ? { maturity: row.id, label: row.label } : null;
}

/** Check a lead time before it is stored. Returns the reason it is refused, or null. */
export function leadTimeProblem(input: LeadTimeInput): string | null {
  if (typeof input.weeks !== "number" || !Number.isFinite(input.weeks) || input.weeks <= 0) return "a lead time must be more than 0 weeks";
  if (input.weeks > LEAD_TIME_MAX_WEEKS) return `a lead time must be at most ${LEAD_TIME_MAX_WEEKS} weeks`;
  if (typeof input.source !== "string" || input.source.trim().length === 0) return "a lead time needs its source (a quote, a submittal, a call): no lead time is guessed";
  if (input.source.trim().length > SOURCE_MAX) return `a lead time's source must be at most ${SOURCE_MAX} characters`;
  if (input.basis !== undefined && !basisTable().row(input.basis)) {
    return `"${input.basis}" isn't a basis rung; use one of ${basisTable().rows.map((r) => r.id).join(", ")}`;
  }
  return null;
}

/**
 * The definition with its lead time set: three type parameters (added when
 * missing) and their values. Geometry, connectors and the other values are
 * kept. Throws with the reason when the lead time is refused.
 */
export function withLeadTime(definition: PartTypeDefinition, input: LeadTimeInput): PartTypeDefinition {
  const problem = leadTimeProblem(input);
  if (problem) throw new Error(`${definition.familyName} ${definition.typeName}: ${problem}.`);
  const typeParams = definition.typeParams.slice();
  const add = (param: PartTypeDefinition["typeParams"][number]) => {
    if (!typeParams.some((p) => p.name === param.name)) typeParams.push(param);
  };
  add({ name: LEAD_TIME_WEEKS_PARAM, label: "Lead time (weeks)", kind: "number", min: 0, max: LEAD_TIME_MAX_WEEKS });
  add({ name: LEAD_TIME_SOURCE_PARAM, label: "Lead time source", kind: "text" });
  const typeValues: Record<string, ParamValue> = { ...definition.typeValues, [LEAD_TIME_WEEKS_PARAM]: input.weeks, [LEAD_TIME_SOURCE_PARAM]: input.source.trim() };
  if (input.basis !== undefined) {
    add({ name: LEAD_TIME_BASIS_PARAM, label: "Lead time basis", kind: "text" });
    typeValues[LEAD_TIME_BASIS_PARAM] = input.basis;
  } else {
    delete typeValues[LEAD_TIME_BASIS_PARAM];
  }
  return { ...definition, typeParams, typeValues };
}

function submittalCovers(s: SubmittalElement, typeId: string, partIds: ReadonlySet<string>): boolean {
  const refs = [s.submittal.offeredFor, ...s.submittal.items.map((i) => i.offeredFor)];
  return refs.some((r) => (r?.typeIds ?? []).some((id) => String(id) === typeId) || (r?.elementIds ?? []).some((id) => partIds.has(String(id))));
}

/** The bill of materials for the model's placed parts, one row per part type, sorted by family then type. */
export function billOfMaterials(elements: Readonly<Record<string, BimElement>>, options: BillOfMaterialsOptions = {}): BillOfMaterials {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (!Number.isFinite(over) || over < 0)) throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  const families = options.families ? new Set(options.families.map((f) => f.trim().toLowerCase())) : null;
  const byType = new Map<string, { type: PartTypeElement; partIds: string[]; quantity: number; measure: BillOfMaterialsRow["measure"] | null }>();
  const submittals = submittalsIn(elements);
  for (const el of elementsOfKind(elements, "part")) {
    if (el.planned !== undefined) continue;
    const type = elements[el.typeId];
    if (type?.kind !== "part_type") continue;
    if (families && !families.has(type.definition.familyName.trim().toLowerCase())) continue;
    let entry = byType.get(type.id);
    if (!entry) {
      entry = { type, partIds: [], quantity: 0, measure: null };
      byType.set(type.id, entry);
    }
    entry.partIds.push(el.id);
    const m = measureElement(elements, el);
    const primary = m?.rule.measures.find((d) => d.primary) ?? m?.rule.measures[0];
    if (!primary) {
      entry.quantity += 1;
      entry.measure ??= { key: "qto.count", unit: "ea", label: "Count" };
      continue;
    }
    entry.measure ??= { key: primary.key, unit: primary.unit ?? "", label: primary.label ?? primary.key };
    const v = m?.values[primary.key];
    entry.quantity += typeof v === "number" ? v : 0;
  }
  const problems: BillOfMaterialsProblem[] = [];
  const rows: BillOfMaterialsRow[] = [...byType.values()].map(({ type, partIds, quantity, measure }) => {
    const d = type.definition;
    const v = d.typeValues;
    const typeId = String(type.id);
    const manufacturer = text(v.manufacturer);
    const modelNumber = text(v.model_number);
    const plainModel = text(v.model);
    const model = modelNumber ?? (plainModel !== null && plainModel.toLowerCase() !== "generic" ? plainModel : null);
    const reading = readValueBasis(type, "manufacturer");
    const basis = reading.known ? (rung(reading.basis.maturity) ?? { maturity: reading.basis.maturity, label: reading.basis.maturity }) : null;
    const weeks = v[LEAD_TIME_WEEKS_PARAM];
    const source = text(v[LEAD_TIME_SOURCE_PARAM]);
    let leadTime: BillLeadTime | null = null;
    if (typeof weeks === "number" && Number.isFinite(weeks)) {
      if (source === null) problems.push({ typeId, message: `${d.familyName} ${d.typeName}: its lead time of ${weeks} weeks has no source, so it isn't used` });
      else leadTime = { weeks, source, basis: rung(text(v[LEAD_TIME_BASIS_PARAM])) };
    }
    const ids = new Set(partIds);
    return {
      typeId,
      family: d.familyName,
      typeName: d.typeName,
      label: `${d.familyName}: ${d.typeName}`,
      quantity: Math.round(quantity * 1000) / 1000,
      measure: measure ?? { key: "qto.count", unit: "ea", label: "Count" },
      partIds: partIds.sort(),
      selected: manufacturer !== null,
      manufacturer,
      model,
      product: manufacturer === null ? GENERIC_NOT_SELECTED : [manufacturer, model].filter(Boolean).join(" "),
      cutSheet: text(v.cut_sheet),
      basis,
      leadTime,
      longLead: over !== undefined && leadTime !== null && leadTime.weeks > over,
      submittals: submittals
        .filter((s) => submittalCovers(s, typeId, ids))
        .map((s) => ({ id: String(s.id), title: s.submittal.title, revision: s.submittal.revision, state: s.submittal.review.state }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  });
  rows.sort((a, b) => a.family.localeCompare(b.family) || a.typeName.localeCompare(b.typeName) || a.typeId.localeCompare(b.typeId));
  return { rows, notSelected: rows.filter((r) => !r.selected).map((r) => r.typeId), longLeadOverWeeks: over ?? null, problems };
}

/** What a reader prints for a missing basis. */
export const BILL_BASIS_NOT_RECORDED = BASIS_NOT_RECORDED;
