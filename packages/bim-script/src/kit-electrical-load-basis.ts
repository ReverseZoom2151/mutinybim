import { builtinPartType, paramUnitBinding, paramValue, resolveConnectors, type ModelState, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { measure, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue } from "./handoff-evidence";

type Phase = "single_phase" | "three_phase" | "dc";
export interface ElectricalConsumerFacts {
  readonly connectedW?: Measure;
  readonly connectedVa?: Measure;
  readonly frequency?: Measure;
  readonly demandVa?: Measure;
  readonly coincidence?: Measure;
  readonly inrush?: Measure;
  readonly phase?: Phase;
}

export interface ElectricalConsumerRow {
  readonly id: string;
  readonly label: string;
  readonly native?: { readonly partId: string; readonly connectorId: string };
  readonly exclusion?: string;
  readonly declared?: { readonly source: HandoffSourcePin; readonly facts: ElectricalConsumerFacts };
}

export interface ElectricalLoadBasisSpec {
  readonly expected?: HandoffSnapshot;
  readonly consumers: readonly ElectricalConsumerRow[];
  readonly utility?: { readonly availableVa: Measure; readonly source: HandoffSourcePin };
  readonly projectDemand?: { readonly demandVa: Measure; readonly source: HandoffSourcePin };
  /** Sourced or unsourced disclosures only. In every case these are kept outside the consumer totals. */
  readonly onsiteSources?: readonly { readonly label: string; readonly source?: HandoffSourcePin }[];
}

type Facts = {
  readonly connectedW?: HandoffValue<"power_real">;
  readonly connectedVa?: HandoffValue<"power_apparent">;
  readonly frequency?: HandoffValue<"frequency">;
  readonly demandVa?: HandoffValue<"power_apparent">;
  readonly coincidence?: HandoffValue<"ratio">;
  readonly inrush?: HandoffValue<"current">;
  readonly phase?: Phase;
};

interface NativeConsumer {
  readonly partId: string;
  readonly connectorId: string;
  readonly state: "read" | "not_read" | "not_electrical";
  readonly voltage?: HandoffValue<"voltage">;
  readonly poles?: number;
}

export interface ElectricalLoadBasisReport {
  readonly schema: "electrical-load-basis/1";
  readonly snapshot: HandoffSnapshot;
  readonly consumers: readonly {
    readonly id: string;
    readonly label: string;
    readonly excluded: string | null;
    readonly native: NativeConsumer | null;
    readonly source: HandoffSourceReceipt | null;
    readonly declared: Facts;
    readonly modeled: Facts;
    readonly counted: { readonly connectedW?: HandoffValue<"power_real">; readonly connectedVa?: HandoffValue<"power_apparent"> };
    readonly unresolved: readonly string[];
  }[];
  readonly connectedSubtotals: {
    readonly real: HandoffValue<"power_real"> | null;
    readonly apparent: HandoffValue<"power_apparent"> | null;
    readonly realRows: number;
    readonly apparentRows: number;
    readonly includedRows: number;
  };
  readonly projectDemand: { readonly value?: HandoffValue<"power_apparent">; readonly source: HandoffSourceReceipt } | null;
  readonly utility: { readonly reportedCapacity?: HandoffValue<"power_apparent">; readonly source: HandoffSourceReceipt } | null;
  readonly onsiteSources: readonly { readonly label: string; readonly source: HandoffSourceReceipt | null }[];
  readonly unresolved: readonly string[];
  readonly purpose: "basis_only";
}

const FIELD = {
  connectedW: ["power_real", "W"],
  connectedVa: ["power_apparent", "VA"],
  frequency: ["frequency", "Hz"],
  demandVa: ["power_apparent", "VA"],
  coincidence: ["ratio", "1"],
  inrush: ["current", "A"],
} as const satisfies Record<string, readonly [Kind, UnitCode]>;
type NumericField = keyof typeof FIELD;
const FIELDS = Object.keys(FIELD) as NumericField[];
const PHASES = new Set<Phase>(["single_phase", "three_phase", "dc"]);
const MAX_ROWS = 50;

function typed<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  const found = handoffValue(value, kind, unit);
  return found && found.value >= 0 ? found : undefined;
}

function fields(input: ElectricalConsumerFacts): Facts {
  const coincidence = typed(input.coincidence, "ratio", "1");
  return {
    connectedW: typed(input.connectedW, "power_real", "W"),
    connectedVa: typed(input.connectedVa, "power_apparent", "VA"),
    frequency: typed(input.frequency, "frequency", "Hz"),
    demandVa: typed(input.demandVa, "power_apparent", "VA"),
    coincidence: coincidence && coincidence.value <= 1 ? coincidence : undefined,
    inrush: typed(input.inrush, "current", "A"),
    phase: input.phase && PHASES.has(input.phase) ? input.phase : undefined,
  };
}

function partReading<N extends NumericField>(part: PartInstance, def: PartTypeDefinition, names: readonly string[], field: N): Measure | undefined {
  const [kind] = FIELD[field];
  for (const name of names) {
    const stored = def.instanceParams.find((p) => p.name === name) ?? def.typeParams.find((p) => p.name === name);
    const units = paramUnitBinding(stored?.unit);
    const raw = paramValue(def, part.values, name);
    if (units?.kind === kind && typeof raw === "number" && Number.isFinite(raw)) return measure(kind, raw, units.unit);
  }
  return undefined;
}

function nativeConsumer(model: ModelState, target: NonNullable<ElectricalConsumerRow["native"]>): { readonly native: NativeConsumer; readonly modeled: Facts } {
  const IDs = { partId: target.partId, connectorId: target.connectorId };
  const part = model.elements[target.partId];
  const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
  const def = type?.kind === "part_type" ? type.definition : part?.kind === "part" ? builtinPartType(part.typeId)?.definition : undefined;
  if (part?.kind !== "part" || !def) return { native: { ...IDs, state: "not_read" }, modeled: {} };
  const ports = resolveConnectors(def, part.values).filter((p) => p.domain === "electrical");
  const port = ports.find((p) => p.id === target.connectorId);
  if (!port) return { native: { ...IDs, state: "not_electrical" }, modeled: {} };
  // An equipment-wide value cannot be counted for each of several mains or standby feeds.
  const unambiguous = ports.length === 1;
  const connectedVa = port.flow !== undefined && Number.isFinite(port.flow) && port.flow >= 0
    ? measure("power_apparent", port.flow, "VA")
    : unambiguous ? partReading(part, def, ["load_va", "va"], "connectedVa") : undefined;
  const modeled = fields({
    connectedVa,
    ...(unambiguous ? {
      connectedW: partReading(part, def, ["load_w", "watts", "input_w"], "connectedW"),
      frequency: partReading(part, def, ["frequency", "frequency_hz"], "frequency"),
      inrush: partReading(part, def, ["inrush", "inrush_a"], "inrush"),
    } : {}),
  });
  const voltage = port.voltage !== undefined && Number.isFinite(port.voltage) && port.voltage > 0
    ? { kind: "voltage" as const, value: port.voltage, unit: "V" as const }
    : undefined;
  return { native: { ...IDs, state: "read", ...(voltage ? { voltage } : {}), ...(port.poles === undefined ? {} : { poles: port.poles }) }, modeled };
}

/** Auditable input inventory. No power factor, demand, service capacity or grid decision is inferred. */
export function electricalLoadBasis(ctx: ScriptContext, spec: ElectricalLoadBasisSpec): ElectricalLoadBasisReport {
  if (spec.consumers.length === 0 || spec.consumers.length > MAX_ROWS || (spec.onsiteSources?.length ?? 0) > MAX_ROWS) {
    throw new ScriptRunError(`Give one to ${MAX_ROWS} consumer rows and at most ${MAX_ROWS} on-site sources.`);
  }
  return savedHandoff(ctx, "electrical.loadBasis", spec.expected, (model) => {
    const ids = new Set<string>();
    const connectors = new Set<string>();
    let watts = 0, va = 0, realRows = 0, apparentRows = 0, includedRows = 0;
    const consumers = spec.consumers.map((row) => {
      if (!row.id.trim() || !row.label.trim() || ids.has(row.id)) throw new ScriptRunError("Give each consumer a unique ID and a label.");
      ids.add(row.id);
      if (row.exclusion !== undefined && !row.exclusion.trim()) throw new ScriptRunError(`Give an exclusion reason for "${row.id}".`);
      if (row.native) {
        const key = JSON.stringify([row.native.partId, row.native.connectorId]);
        if (connectors.has(key)) throw new ScriptRunError(`The same part connector is named twice, including "${row.id}". Give each connector one consumer row.`);
        connectors.add(key);
      }
      const { native, modeled }: { native: NativeConsumer | null; modeled: Facts } = row.native ? nativeConsumer(model, row.native) : { native: null, modeled: {} };
      const source = row.declared ? handoffSource(model, row.declared.source) : null;
      const declared: Facts = row.declared ? fields(row.declared.facts) : {};
      const unresolved: string[] = [];
      const counted: { connectedW?: HandoffValue<"power_real">; connectedVa?: HandoffValue<"power_apparent"> } = {};
      // Replaced or unavailable sources stay visible but don't contribute trusted values.
      if (row.native && native?.state !== "read") unresolved.push("Native part, type or electrical connector not available.");
      if (source && source.status !== "pinned") unresolved.push("Declared source is not pinned to this saved model.");
      if (!row.native && !row.declared && row.exclusion === undefined) unresolved.push("No native or declared evidence was supplied.");
      const read = <K extends NumericField>(field: K): Facts[K] => {
        const declaredValue = source?.status === "pinned" ? declared[field] : undefined;
        const modeledValue = modeled[field];
        if (row.declared?.facts[field] !== undefined && !declared[field]) {
          unresolved.push(`The declared ${field} is not valid for that field.`);
          if (source?.status === "pinned") return undefined;
        }
        if (declaredValue && modeledValue && Math.abs(declaredValue.value - modeledValue.value) > 1e-7) {
          unresolved.push(`Declared and modeled ${field} disagree.`);
          return undefined;
        }
        return declaredValue ?? modeledValue;
      };
      // A modeled connector doesn't identify the supply phase by its pole count.
      const phase = source?.status === "pinned" ? declared.phase : undefined;
      if (!row.exclusion) {
        includedRows += 1;
        const missing: string[] = [];
        for (const field of FIELDS) {
          const value = field === "connectedW" ? (counted.connectedW = read(field))
            : field === "connectedVa" ? (counted.connectedVa = read(field)) : read(field);
          if (!value && !(field === "frequency" && phase === "dc")) missing.push(field);
        }
        if (counted.connectedW) { watts += counted.connectedW.value; realRows++; }
        if (counted.connectedVa) { va += counted.connectedVa.value; apparentRows++; }
        if (!phase) missing.push("phase");
        if (missing.length) unresolved.push(`Missing or unresolved: ${missing.join(", ")}.`);
      }
      return { id: row.id, label: row.label, excluded: row.exclusion ?? null, native, source, declared, modeled, counted, unresolved };
    });
    const declaredPower = (item: { readonly source: HandoffSourcePin } | undefined, value: Measure | undefined) => {
      if (!item) return null;
      const source = handoffSource(model, item.source);
      return { value: source.status === "pinned" ? typed(value, "power_apparent", "VA") : undefined, source };
    };
    const demand = declaredPower(spec.projectDemand, spec.projectDemand?.demandVa);
    const capacity = declaredPower(spec.utility, spec.utility?.availableVa);
    const unresolved: string[] = [];
    if (!demand?.value) unresolved.push("No pinned project demand was supplied. Consumer figures are not a project demand.");
    if (!capacity?.value) unresolved.push("No pinned utility capacity was supplied.");
    if (!Number.isFinite(watts) || !Number.isFinite(va)) throw new ScriptRunError("The connected totals are too large to report.");
    return {
      schema: "electrical-load-basis/1",
      snapshot: { modelId: model.modelId, revision: model.revision },
      consumers,
      connectedSubtotals: {
        real: realRows ? { kind: "power_real", unit: "W", value: watts } : null,
        apparent: apparentRows ? { kind: "power_apparent", unit: "VA", value: va } : null,
        realRows, apparentRows, includedRows,
      },
      projectDemand: demand,
      utility: capacity ? { reportedCapacity: capacity.value, source: capacity.source } : null,
      onsiteSources: (spec.onsiteSources ?? []).map((s) => ({ label: s.label, source: s.source ? handoffSource(model, s.source) : null })),
      unresolved,
      purpose: "basis_only",
    };
  });
}
