import { builtinPartType, linkAdapterId, partBaseMm, resolveConnectors, type ModelState } from "@permitzip/bim-kernel";
import { isCurrencyCode, money, type Measure, type MoneyAmount } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue } from "./handoff-evidence";

type Endpoint = { readonly partId: string; readonly connectorId: string };
type MoneyEvidence = { readonly amount: MoneyAmount; readonly reference: string; readonly source: HandoffSourcePin };
type MoneyReceipt = Omit<MoneyEvidence, "source" | "amount"> & { readonly source: HandoffSourceReceipt; readonly amount: MoneyAmount | null };
export interface UtilityBoundarySpec {
  readonly expected?: HandoffSnapshot;
  readonly boundary: {
    readonly endpoint: Endpoint;
    readonly identifier: string;
    readonly utilitySide: string;
    readonly customerSide: string;
    readonly source: HandoffSourcePin;
  };
  readonly receiving: Endpoint;
  readonly feederId?: string;
  /** Native logical output, e.g. bus, when different from the demarcation connector on that part. */
  readonly feederSourcePort?: string;
  readonly estimate?: MoneyEvidence;
  readonly utilityIssuedCharge?: MoneyEvidence & { readonly issuingUtility: string };
  readonly design?: {
    readonly authorReference: string;
    readonly capacity: Measure;
    readonly voltage: Measure;
    readonly frequency: Measure;
    readonly source: HandoffSourcePin;
  };
  readonly requiredInputs?: readonly { readonly id: string; readonly description: string; readonly source?: HandoffSourcePin }[];
}

type EndpointReceipt = Endpoint & {
  readonly state: "read" | "missing_part" | "missing_connector" | "missing_level";
  readonly levelId: string | null;
  readonly placement: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length">; readonly z: HandoffValue<"length"> } | null;
  readonly connectorVoltage: HandoffValue<"voltage"> | null;
};
export interface UtilityBoundaryReport {
  readonly schema: "utility-boundary/1";
  readonly purpose: "connection_evidence_only";
  readonly snapshot: HandoffSnapshot;
  readonly boundary: { readonly identifier: string; readonly endpoint: EndpointReceipt; readonly utilitySide: string; readonly customerSide: string; readonly source: HandoffSourceReceipt };
  readonly receiving: EndpointReceipt;
  readonly modeledFeeder: { readonly id: string; readonly state: "matches" | "not_read" | "different_ends" } | null;
  readonly estimate: MoneyReceipt | null;
  readonly utilityIssuedCharge: (MoneyReceipt & { readonly issuingUtility: string }) | null;
  readonly design: {
    readonly authorReference: string;
    readonly capacity: HandoffValue<"power_apparent"> | null;
    readonly voltage: HandoffValue<"voltage"> | null;
    readonly frequency: HandoffValue<"frequency"> | null;
    readonly source: HandoffSourceReceipt;
  } | null;
  readonly requiredInputs: readonly { readonly id: string; readonly description: string; readonly status: "unresolved" | "reference_present"; readonly source: HandoffSourceReceipt | null }[];
  readonly unresolved: readonly string[];
}

const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value });
const inScope = (v: string) => !!v.trim();

function endpointOf(model: ModelState, endpoint: Endpoint): EndpointReceipt {
  const missing = { ...endpoint, placement: null, levelId: null, connectorVoltage: null };
  const part = model.elements[endpoint.partId];
  if (part?.kind !== "part" || part.planned !== undefined) return { ...missing, state: "missing_part" };
  const record = model.elements[part.typeId];
  const type = record?.kind === "part_type" ? record.definition : builtinPartType(part.typeId)?.definition;
  const connector = type ? resolveConnectors(type, part.values).find((c) => c.domain === "electrical" && c.id === endpoint.connectorId) : undefined;
  if (!connector) return { ...missing, levelId: part.levelId, state: "missing_connector" };
  if (model.elements[part.levelId]?.kind !== "level") return { ...missing, levelId: part.levelId, state: "missing_level" };
  const z = partBaseMm(model, part);
  const v = connector.voltage;
  return { ...endpoint, state: "read", levelId: part.levelId, placement: { x: mm(part.position.x), y: mm(part.position.y), z: mm(z) },
    connectorVoltage: v !== undefined && v > 0 && Number.isFinite(v) ? { kind: "voltage", unit: "V", value: v } : null };
}

function chargeOf(model: ModelState, input: MoneyEvidence | undefined, usable = true): MoneyReceipt | null {
  if (!input) return null;
  const source = handoffSource(model, input.source);
  const reference = input.reference.trim();
  const { currency, minor } = input.amount;
  const valid = usable && !!reference && source.status === "pinned" && Number.isSafeInteger(minor) && minor >= 0 && isCurrencyCode(currency);
  return { source, reference, amount: valid ? money(minor, currency) : null };
}

/** Service size and cost are not implied by identifying the point of responsibility. */
export function utilityBoundary(ctx: ScriptContext, input: UtilityBoundarySpec): UtilityBoundaryReport {
  const requiredInputs = input.requiredInputs ?? [];
  if (requiredInputs.length > 20 || new Set(requiredInputs.map((r) => r.id)).size !== requiredInputs.length
    || requiredInputs.some(({ id, description }) => !inScope(id) || !inScope(description))) {
    throw new ScriptRunError("Give each outstanding connection input an ID and description. Use at most 20 inputs.");
  }
  if (![input.boundary.identifier, input.boundary.utilitySide, input.boundary.customerSide].every(inScope)) {
    throw new ScriptRunError("Name the service demarcation and the responsibilities on both sides.");
  }
  if (input.boundary.endpoint.partId === input.receiving.partId && input.boundary.endpoint.connectorId === input.receiving.connectorId) {
    throw new ScriptRunError("The demarcation and receiving equipment cannot name the same connector.");
  }
  return savedHandoff(ctx, "electrical.utilityBoundary", input.expected, (model) => {
    const boundary = { identifier: input.boundary.identifier, endpoint: endpointOf(model, input.boundary.endpoint),
      utilitySide: input.boundary.utilitySide, customerSide: input.boundary.customerSide, source: handoffSource(model, input.boundary.source) };
    const receiving = endpointOf(model, input.receiving);
    const feeder = input.feederId ? model.elements[input.feederId] : undefined;
    const feederMatch = feeder?.kind === "service_link" && linkAdapterId(feeder) === "electrical" && feeder.role === "feeder"
      ? feeder.source.elementId === boundary.endpoint.partId && feeder.source.port === (input.feederSourcePort ?? boundary.endpoint.connectorId)
        && feeder.members.length === 1 && feeder.members[0]?.elementId === receiving.partId && feeder.members[0].connector === receiving.connectorId
      : null;
    const modeledFeeder = input.feederId ? { id: input.feederId, state: feederMatch === null ? "not_read" as const : feederMatch ? "matches" as const : "different_ends" as const } : null;
    const estimate = chargeOf(model, input.estimate);
    const issuer = input.utilityIssuedCharge?.issuingUtility.trim() ?? "";
    const issued = chargeOf(model, input.utilityIssuedCharge, !!issuer);
    const utilityIssuedCharge = issued ? { ...issued, issuingUtility: issuer } : null;
    const design = input.design;
    const designSource = design ? handoffSource(model, design.source) : null;
    const parsed = design && designSource && design.authorReference.trim() && designSource.status === "pinned" ? {
      capacity: handoffValue(design.capacity, "power_apparent", "VA"),
      voltage: handoffValue(design.voltage, "voltage", "V"),
      frequency: handoffValue(design.frequency, "frequency", "Hz"),
    } : undefined;
    const positive = <K extends "voltage" | "frequency" | "power_apparent">(v: HandoffValue<K> | undefined): HandoffValue<K> | null => v && v.value > 0 ? v : null;
    const designReceipt = design && designSource ? { authorReference: design.authorReference, source: designSource,
      capacity: positive(parsed?.capacity), voltage: positive(parsed?.voltage), frequency: positive(parsed?.frequency) } : null;
    const required = requiredInputs.map(({ id, description, source: pin }) => {
      const source = pin ? handoffSource(model, pin) : null;
      return { id, description, source, status: source?.status === "pinned" ? "reference_present" as const : "unresolved" as const };
    });
    const unresolved: string[] = [];
    if (boundary.endpoint.state !== "read" || boundary.source.status !== "pinned") unresolved.push("Read the modeled demarcation and its matching source.");
    if (receiving.state !== "read") unresolved.push("Read the placed receiving equipment and its exact electrical connector.");
    if (!modeledFeeder || modeledFeeder.state !== "matches") unresolved.push("No supplied modeled feeder matches these endpoints. This does not assess utility service availability.");
    if (!estimate?.amount) unresolved.push("No current estimate was evidenced.");
    if (!utilityIssuedCharge?.amount) unresolved.push("No current utility-issued charge was evidenced. Do not treat an estimate as that charge.");
    if (!designReceipt?.capacity || !designReceipt.voltage || !designReceipt.frequency) unresolved.push("No complete source-pinned electrical design was supplied.");
    if (designReceipt?.voltage && receiving.connectorVoltage && Math.abs(designReceipt.voltage.value - receiving.connectorVoltage.value) > 1e-6) {
      unresolved.push("The stated receiving voltage differs from the native equipment connector.");
    }
    if (required.some((r) => r.status === "unresolved")) unresolved.push("The connection has outstanding listed inputs.");
    return { schema: "utility-boundary/1", purpose: "connection_evidence_only", snapshot: { modelId: model.modelId, revision: model.revision },
      boundary, receiving, modeledFeeder, estimate, utilityIssuedCharge, design: designReceipt, requiredInputs: required, unresolved };
  });
}
