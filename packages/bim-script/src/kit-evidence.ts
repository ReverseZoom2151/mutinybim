import { readBasis, readValueBasis, type ValueBasis } from "@permitzip/bim-kernel/basis";
import type { BimElement } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";

export interface EvidenceRef {
  readonly elementId: string;
  /** A native field or stored parameter. Omit for the whole record. */
  readonly key?: string;
}

export type EvidenceWrite = EvidenceRef & {
  readonly basis: (ValueBasis & { readonly confidence?: "high" | "medium" | "low" }) | null;
};

export interface EvidenceInput extends EvidenceRef {
  readonly version: number;
  readonly kind: string;
  readonly basis: ValueBasis | null;
}

export interface EvidenceResult<T = unknown> {
  readonly value: T;
  readonly inputs: readonly EvidenceInput[];
  readonly weakest: string | null;
  readonly assumptions: readonly EvidenceInput[];
  readonly summary: string;
}

/** Only rank evidence grades we understand. Other maturities stay visible without an optimistic guess. */
const grades = ["assumed", "inferred", "observed"] as const;

export function recordEvidence(ctx: ScriptContext, input: EvidenceWrite): void {
  ctx.edit({ ...input, type: "set_element_basis" });
}

// A working copy can change before versions advance at commit. Keep its immutable record
// identities out of reports and reject stale, copied or unrelated result objects.
const snapshots = new WeakMap<EvidenceResult, ReadonlyMap<string, BimElement>>();

/** Read the actual attributes before evaluating the result. A reused result contributes all its inputs. */
export function evidenceResult<T>(
  ctx: ScriptContext,
  dependencies: readonly (EvidenceRef | EvidenceResult)[],
  calculate: (values: readonly unknown[]) => T,
): EvidenceResult<T> {
  if (!dependencies.length) throw new Error("Name at least one model input for this result.");
  const records = new Map<string, BimElement>();
  const inputs = new Map<string, EvidenceInput>();
  const add = (input: EvidenceInput) => inputs.set(JSON.stringify([input.elementId, input.key]), input);
  const values = dependencies.map((dependency) => {
    if ("inputs" in dependency) {
      const prior = snapshots.get(dependency);
      if (!prior) throw new Error("Use an earlier evidence result from this run.");
      for (const [id, record] of prior) {
        if (ctx.model.get(id) !== record) throw new Error("An input changed. Recompute the earlier result.");
        records.set(id, record);
      }
      for (const input of dependency.inputs) add(input);
      return dependency.value;
    }
    const { elementId, key } = dependency;
    const element = ctx.model.get(elementId);
    records.set(elementId, element);
    const ref = { elementId, kind: element.kind, version: element.version };
    const whole = readBasis(element);
    if (key === undefined) {
      add({ ...ref, basis: whole.known ? whole.basis : null });
      return element;
    }
    // A verified attribute does not make an assumed placeholder real.
    const reading = readValueBasis(element, key);
    if (whole.known && whole.basis.maturity === "assumed" && reading.known && reading.basis !== whole.basis) {
      add({ ...ref, basis: whole.basis });
    }
    add({ ...ref, key, basis: reading.known ? reading.basis : null });
    const fields: Record<string, unknown> = { ...element };
    if (Object.hasOwn(fields, key)) return fields[key];
    const stored = fields.values;
    if (stored && typeof stored === "object" && Object.hasOwn(stored, key)) return (stored as Record<string, unknown>)[key];
    if (key === "position" && fields.start && fields.end) return { start: fields.start, end: fields.end };
    throw new Error(`${elementId} has no readable attribute ${key}.`);
  });
  const rows = [...inputs.values()];
  const assumptions = rows.filter((input) => input.basis?.maturity === "assumed");
  const ranked = rows.map((row) => grades.findIndex((grade) => grade === row.basis?.maturity));
  const weakest = grades[Math.min(...ranked)] ?? null;
  const summary = [
    weakest?.toUpperCase() ?? "UNRANKED",
    ...assumptions.map((row) => `depends on ASSUMED ${row.kind.split(".").pop()} ${row.elementId}${row.key ? "." + row.key : ""}`),
  ].join(" · ");
  const result = Object.freeze({ value: calculate(values), inputs: Object.freeze(rows.map((row) => Object.freeze(row))), weakest, assumptions, summary });
  snapshots.set(result, records);
  return result;
}
