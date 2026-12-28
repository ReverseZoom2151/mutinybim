import { basisInputsOf, summarizeBasis, type BasisInput, type BasisSummary } from "@permitzip/bim-kernel/basis";
import { storedField, type BimElement } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

/**
 * Where a value came from, written and carried into a result (#2315). `setValueBasis` stages
 * `set_element_basis`; `valueBasisResult` reads the inputs a calculation uses and returns its value with
 * their bases, the weakest rung and every placeholder. A result can be an input to another, so a
 * placeholder two steps back is still named.
 */

/** One value on a record, by the key the record stores it under (`height`, `architecture.risers`), or the whole record. */
export interface ValueRef {
  readonly elementId: string;
  readonly key?: string;
}

export interface ValueBasisWrite extends ValueRef {
  /** Null clears this entry only. */
  readonly basis: {
    readonly maturity: string;
    readonly source?: { readonly kind: string; readonly ref?: string };
    readonly confidence?: "high" | "medium" | "low";
    readonly at?: string;
  } | null;
}

export interface ValueBasisResult<T = unknown> extends BasisSummary {
  readonly value: T;
  /** Every input it depends on, once each, earlier results' included. */
  readonly inputs: readonly BasisInput[];
}

/** Record where one value (with `key`) or a whole record came from; `basis: null` clears it. */
export function setValueBasis(ctx: ScriptContext, write: ValueBasisWrite): void {
  if (!write || typeof write.elementId !== "string" || !write.elementId) throw new ScriptRunError('Name the element: building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } }).');
  if (write.basis === undefined) throw new ScriptRunError("Give a basis, or null to clear it.");
  ctx.edit({ type: "set_element_basis", elementId: write.elementId, ...(write.key !== undefined ? { key: write.key } : {}), basis: write.basis });
}

// The records a result read, so a later result can tell when one changed under it.
const READ = new WeakMap<object, ReadonlyMap<string, BimElement>>();

function valueOf(el: BimElement, key: string | undefined): unknown {
  if (key === undefined) return el;
  if (Object.hasOwn(el, key)) return storedField(el, key);
  const values = storedField(el, "values");
  if (typeof values === "object" && values !== null && Object.hasOwn(values, key)) return storedField(values, key);
  throw new ScriptRunError(`${el.id} stores no value "${key}". Name a field it has (height, widthMm) or a stored value (architecture.risers), or leave key out to use the whole record.`);
}

/** Work out a value from model inputs and earlier results, and return it with what it depends on. */
export function valueBasisResult<T>(ctx: ScriptContext, inputs: readonly (ValueRef | ValueBasisResult)[], calculate: (values: readonly unknown[]) => T): ValueBasisResult<T> {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new ScriptRunError("Name at least one input: a { elementId, key } or an earlier result.");
  if (typeof calculate !== "function") throw new ScriptRunError("Give the calculation as a function of the input values.");
  const { values, list, read } = onWorking(ctx, "building.valueBasisResult", (model) => {
    const read = new Map<string, BimElement>();
    const rows = new Map<string, BasisInput>();
    const add = (row: BasisInput) => {
      const id = JSON.stringify([row.elementId, row.key ?? null, row.from === "value"]);
      if (!rows.has(id)) rows.set(id, row);
    };
    const values = inputs.map((input) => {
      if ("inputs" in input) {
        const earlier = READ.get(input);
        if (!earlier) throw new ScriptRunError("Use a result building.valueBasisResult returned in this run.");
        for (const [id, el] of earlier) {
          if (model.elements[id] !== el) throw new ScriptRunError(`${id} changed after an earlier result read it. Work that result out again first.`);
          read.set(id, el);
        }
        for (const row of input.inputs) add(row);
        return input.value;
      }
      const el = model.elements[input.elementId];
      if (!el) throw new ScriptRunError(`No element "${input.elementId}" in what this script reads.`);
      read.set(el.id, el);
      for (const row of basisInputsOf(el, input.key)) add(row);
      return valueOf(el, input.key);
    });
    return { values, list: [...rows.values()], read };
  });
  const result = Object.freeze({ value: calculate(values), inputs: Object.freeze(list), ...summarizeBasis(list) });
  READ.set(result, read);
  return result;
}
