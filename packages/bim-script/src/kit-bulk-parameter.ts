import { activeClassRegistry, canonicalJson, commandSchema, elementClass, executeCommand, withPackParameters, withUpgradePolicy,
  type BimElement, type Command, type FieldDef, type ModelState, type ParamValue } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { hasSliceFeature, onWorkingWithTouched, sliceOf } from "./working";

export interface BulkParameterReviewSpec {
  readonly ids: readonly string[];
  readonly parameter: string;
  /** One registered value. Null clears only this explicit instance override. */
  readonly value: string | boolean | Measure | null;
  /** Reject a preview if the saved revision has moved since selection. */
  readonly expected?: { readonly modelId: string; readonly revision: number };
}
type SetValues = Extract<Command, { type: "set_element_values" }>;
type ReviewState = "eligible" | "unchanged" | "unavailable" | "incompatible" | "refused" | "other_changes";
type ReviewRow = { readonly id: string; readonly state: ReviewState; readonly reason?: string };
export type BulkParameterReview =
  | { readonly ok: false; readonly message: string }
  | { readonly ok: true; readonly parameter: string; readonly snapshot: { readonly modelId: string; readonly revision: number };
    readonly total: number; readonly existing: "empty" | "uniform" | "mixed"; readonly rows: readonly ReviewRow[];
    readonly command: SetValues | null; readonly message?: string };

const MAX_SELECTED = 64;
const own = (obj: object, key: string): unknown => Object.getOwnPropertyDescriptor(obj, key)?.value;
function stored(el: BimElement, key: string): ParamValue | null {
  const values = "values" in el ? el.values : undefined;
  const value = values && own(values, key);
  return typeof value === "boolean" || typeof value === "string" || typeof value === "number" ? value : null;
}

function writeValue(field: FieldDef, value: BulkParameterReviewSpec["value"]): ParamValue | null | undefined {
  if (value === null) return null;
  if (field.valueType === "boolean") return typeof value === "boolean" ? value : undefined;
  if (field.valueType === "text" || field.valueType === "choice") {
    const choices = field.constraint?.choices ?? field.choices;
    return typeof value === "string" && value.length <= (field.maxLength ?? 400) &&
      (field.valueType !== "choice" || !!choices?.includes(value)) ? value : undefined;
  }
  if (field.valueType !== "quantity" || !field.kind || typeof value !== "object" || value.kind !== field.kind || !Number.isFinite(value.value)) return undefined;
  const number = field.storedUnit ? measureIn(value, field.storedUnit) : value.value;
  if (!Number.isFinite(number) || number < (field.constraint?.min ?? -Infinity) || number > (field.constraint?.max ?? Infinity)) return undefined;
  return number;
}

const writeCommand = (elementIds: readonly string[], key: string, value: ParamValue | null): SetValues =>
  ({ type: "set_element_values", elementIds: [...elementIds], values: { [key]: value } });

/** Ordinary edit bookkeeping is fine; untouched stored fields must remain identical. */
function otherFields(el: BimElement, key: string): string {
  const { version: _version, authoredRev: _auth, values, valueBasis, ...rest } = el as unknown as BimElement & {
    readonly values?: Readonly<Record<string, unknown>>; readonly valueBasis?: Readonly<Record<string, unknown>>;
  };
  const preserved = Object.fromEntries(Object.entries(values ?? {}).filter(([k]) => k !== key));
  return canonicalJson([rest, preserved, Object.fromEntries(Object.entries(valueBasis ?? {}).filter(([id]) => id !== key))]);
}

/** Select compatible rows for one registered field without modifying the saved model. */
export function bulkParameterReview(ctx: ScriptContext, spec: BulkParameterReviewSpec): BulkParameterReview {
  const slice = sliceOf(ctx);
  if (slice?.complete !== true) return { ok: false, message: "Read the complete model before reviewing a bulk parameter change, including the groups and category locks." };
  return onWorkingWithTouched(ctx, "building.bulkParameterReview", (model, touched): BulkParameterReview => {
    if (touched.length > 0) return { ok: false, message: "Review this change on the saved model before proposing edits." };
    if (spec.expected && (model.revision !== spec.expected.revision || model.modelId !== spec.expected.modelId)) {
      return { ok: false, message: "The saved model or revision changed. Select those elements again." };
    }
    return review(model, spec, (feature) => hasSliceFeature(ctx, feature));
  });
}

function review(model: ModelState, spec: BulkParameterReviewSpec, readsFeature: (feature: string) => boolean): BulkParameterReview {
  const ids = [...new Set(spec.ids)];
  const key = spec.parameter;
  if (!ids.length || ids.length > MAX_SELECTED || ids.some((id) => !id.trim() || id.length > 160) ||
      !commandSchema.safeParse(writeCommand([ids[0]!], key, null)).success) {
    return { ok: false, message: `Choose one registered parameter and up to ${MAX_SELECTED} exact element IDs.` };
  }
  const registry = withPackParameters(activeClassRegistry());
  const before = new Set<ParamValue | null>();
  const rows: ReviewRow[] = [];
  const selected: string[] = [];
  let commonValue: ParamValue | null | undefined;
  let mixedStorage = false;
  const interpret = (command: SetValues) => withUpgradePolicy(readsFeature, () => executeCommand(model, command));
  const uncheckedChange = (next: ModelState, changed: readonly string[], requested: ReadonlySet<string>) =>
    changed.length !== requested.size || changed.some((id) => {
      const after = next.elements[id], prior = model.elements[id];
      return !requested.has(id) || !prior || !after || otherFields(prior, key) !== otherFields(after, key);
    });
  for (const id of ids) {
    const el = own(model.elements, id) as BimElement | undefined;
    if (!el || ("deleted" in el && el.deleted)) { rows.push({ id, state: "unavailable" }); continue; }
    const cls = elementClass(model.elements, el), field = cls ? registry.field(cls, key) : undefined;
    if (!field || field.key !== key || field.binding !== "instance" || field.writer.kind !== "command" || field.writer.command !== "set_element_values" || field.writer.argument !== key) {
      rows.push({ id, state: "incompatible", reason: "This class doesn't store that editable instance parameter." }); continue;
    }
    const previous = stored(el, key);
    before.add(previous);
    const value = writeValue(field, spec.value);
    if (value === undefined) { rows.push({ id, state: "incompatible", reason: "That value doesn't fit this parameter's kind, allowed values or unit." }); continue; }
    if (value === previous) { rows.push({ id, state: "unchanged" }); continue; }
    const command = writeCommand([id], key, value);
    const parsed = commandSchema.safeParse(command);
    if (!parsed.success) { rows.push({ id, state: "incompatible", reason: "The model doesn't accept that stored value." }); continue; }
    const checked = interpret(command);
    if (!checked.ok) { rows.push({ id, state: "refused", reason: checked.error.message }); continue; }
    if (uncheckedChange(checked.model, checked.changedIds, new Set([id])) || stored(checked.model.elements[id]!, key) !== value) {
      rows.push({ id, state: "other_changes", reason: "This value also changes other model fields or records. Review it separately." }); continue;
    }
    if (commonValue !== undefined && commonValue !== value) mixedStorage = true;
    else commonValue = value;
    rows.push({ id, state: "eligible" }); selected.push(id);
  }

  const outcome = { ok: true as const, parameter: key, snapshot: { modelId: model.modelId, revision: model.revision }, total: ids.length,
    existing: (before.size > 1 ? "mixed" : before.size === 1 && !before.has(null) ? "uniform" : "empty") as "mixed" | "uniform" | "empty" };
  const withRefusal = (message: string): BulkParameterReview => ({ ...outcome, command: null, message,
    rows: rows.map((row) => row.state === "eligible" ? { ...row, state: "other_changes", reason: message } : row) });
  if (mixedStorage) return withRefusal("The selected classes store that quantity differently. Review each compatible class separately.");
  if (!selected.length || commonValue === undefined) return { ...outcome, command: null, rows };
  const command = writeCommand(selected, key, commonValue);
  const checked = interpret(command);
  if (!checked.ok) return withRefusal(checked.error.message);
  if (uncheckedChange(checked.model, checked.changedIds, new Set(selected)) || selected.some((id) => stored(checked.model.elements[id]!, key) !== commonValue)) {
    return withRefusal("This combined edit would touch other fields or records. Review the changes individually.");
  }
  return { ...outcome, command, rows };
}
