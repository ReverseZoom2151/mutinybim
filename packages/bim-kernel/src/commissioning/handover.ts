// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import { runNeighbours } from "../routing/derive";
import type { BimElement, ModelState } from "../types";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/);
const label = z.string().trim().min(1).max(240).regex(/^[^\p{Cc}]+$/u);
const hash = z.string().regex(/^[a-f0-9]{64}$/, "Give the exact SHA-256 of the original evidence file.");
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const date = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a real YYYY-MM-DD evidence date.");
const scope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("routed-system"), systemId: id, anchorRunIds: z.array(id).min(1).max(128) }).strict(),
  z.object({ kind: z.literal("service-link"), systemId: id }).strict(),
]);

const component = z.object({ elementId: id, discipline: id }).strict();
const testPlan = z.object({ id, label, discipline: id, componentIds: z.array(id).min(1).max(500) }).strict();
const manualPlan = z.object({ id, label, discipline: id, componentId: id, purpose: z.enum(["operate", "maintain"]) }).strict();
const systemPlan = z.object({ id, label, target: scope, components: z.array(component).min(1).max(2_000),
  tests: z.array(testPlan).max(1_000), manuals: z.array(manualPlan).max(1_000) }).strict();
const planSchema = z.object({ id, modelId: id, modelRevision: revision, systems: z.array(systemPlan).min(1).max(100) }).strict();

const source = z.object({ sourceId: id, version: id, sha256: hash.optional(), digest: z.string().regex(CONTENT_DIGEST_RE).optional(), recordedBy: id, date,
  kind: z.enum(["installation-record", "test-report", "operating-manual", "maintenance-manual", "warranty"]) }).strict()
  .refine((value) => (value.digest === undefined) !== (value.sha256 === undefined), "Name exactly one digest for the original evidence file.");
const baseEvidence = { id, system: id, modelRevision: revision, source };
const currentPin = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const installation = z.object({ ...baseEvidence, componentId: id, assetTag: label, inspectionRef: id, componentPin: currentPin.optional() }).strict();
const installationPin = z.strictObject({ id, digest: currentPin });
const testEvidence = z.object({ ...baseEvidence, testId: id, outcome: z.enum(["pass", "fail", "inconclusive"]),
  methodRef: id, installations: z.array(id).min(1).max(500), installationPins: z.array(installationPin).min(1).max(500).optional() }).strict();
const manualEvidence = z.object({ ...baseEvidence, manualId: id, installationId: id, installationPin: currentPin.optional() }).strict();
const evidence = z.object({ installations: z.array(installation).max(6_000).optional(),
  tests: z.array(testEvidence).max(6_000).optional(), manuals: z.array(manualEvidence).max(6_000).optional() }).strict();

export type CommissioningPlan = z.infer<typeof planSchema>;
export type CommissioningEvidence = z.infer<typeof evidence>;
type PlannedSystem = z.infer<typeof systemPlan>;
type Installation = z.infer<typeof installation>;
type TestEvidence = z.infer<typeof testEvidence>;
type ManualEvidence = z.infer<typeof manualEvidence>;

type NativeBasis = "in-declared-scope" | "outside-declared-scope" | "model-record-unavailable" | "unverified-scope";
type CheckState = "recorded" | "recorded-pass" | "recorded-fail" | "inconclusive" | "missing" | "stale" | "blocked" | "wrong-document" | "conflicting";
interface EvidenceRow<T> {
  readonly state: CheckState;
  readonly current: T | null;
  readonly prior: readonly T[];
}
interface DisciplineCoverage {
  readonly discipline: string;
  readonly installations: { readonly recorded: number; readonly declared: number };
  readonly tests: { readonly passing: number; readonly declared: number };
  readonly manuals: { readonly recorded: number; readonly declared: number };
  readonly outstanding: readonly string[];
}

export interface CommissioningSystemReport {
  readonly id: string;
  readonly label: string;
  readonly target: PlannedSystem["target"];
  readonly scopeStatus: "declared-connected-routes" | "declared-service-link" | "scope-unavailable";
  readonly unreadAnchors: readonly string[];
  readonly unlistedNativeMembers: readonly string[];
  readonly components: readonly (z.infer<typeof component> & EvidenceRow<Installation> & {
    readonly basis: NativeBasis; readonly componentPin: string | null; readonly currentInstallationPin: string | null;
  })[];
  readonly tests: readonly (z.infer<typeof testPlan> & EvidenceRow<TestEvidence>)[];
  readonly manuals: readonly (z.infer<typeof manualPlan> & EvidenceRow<ManualEvidence>)[];
  readonly coverage: readonly DisciplineCoverage[];
}

export interface CommissioningHandover {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly planId: string;
  readonly modelRead: "saved-model" | "declared-slice";
  readonly sourceChecks: "declared_pins_only";
  readonly systems: readonly CommissioningSystemReport[];
  readonly sha256: string;
}

const maxWalk = 20_000;
const deleted = (el: BimElement) => "deleted" in el && el.deleted === true;
const physical = (el: BimElement | undefined): el is Extract<BimElement, { kind: "part" | "run_segment" | "run_fitting" }> =>
  !!el && !deleted(el) && (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting");
const membershipKey = (system: string, row: string) => JSON.stringify([system, row]);
const pin = (value: object): string => `sha256:${sha256HexOf(canonicalize(value))}`;

function pinComponent(model: Pick<ModelState, "modelId" | "elements">, element: BimElement | undefined, target: PlannedSystem["target"]): string | null {
  if (!physical(element) || (element.kind === "part" && element.planned)) return null;
  const dependencies = new Set<string>();
  const basis = model.elements[target.systemId];
  if (!basis || deleted(basis)) return null;
  if ("levelId" in element && element.levelId) dependencies.add(element.levelId);
  if (element.kind === "part") {
    if (element.host?.kind === "linked") return null;
    if (model.elements[element.typeId]?.kind !== "part_type") return null;
    dependencies.add(element.typeId);
    if (element.host) dependencies.add(element.host.elementId);
    if (element.planeId) dependencies.add(element.planeId);
  }
  const records = [...dependencies].sort().map((key) => model.elements[key]);
  if (records.some((record) => !record || deleted(record))) return null;
  // The full records deliberately make changes in a selected member's native inputs conservative.
  return pin({ format: "mutiny-handover-component-v1", modelId: model.modelId, target, basis, element, records });
}

function unique(values: readonly string[], labelText: string): void {
  if (new Set(values).size !== values.length) throw new Error(`Name each ${labelText} only once.`);
}

function routedNativeMembers(elements: ModelState["elements"], systemId: string, anchors: readonly string[]) {
  const members = new Set<string>(), unread: string[] = [], queue: string[] = [], seen = new Set<string>();
  const adjacency = new Map<string, ReadonlySet<string>>();
  const neighbours = (node: string) => {
    const previous = adjacency.get(node);
    if (previous) return previous;
    const next = new Set(runNeighbours(elements, node));
    adjacency.set(node, next);
    return next;
  };
  const routed = (el: BimElement | undefined) => physical(el) && el.kind !== "part" && el.systemId === systemId;
  for (const anchor of anchors) {
    if (routed(elements[anchor])) { queue.push(anchor); seen.add(anchor); }
    else unread.push(anchor);
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    const el = elements[node.split("#", 1)[0]!];
    if (!physical(el) || (el.kind !== "part" && el.systemId !== systemId)) continue;
    members.add(el.id);
    for (const next of neighbours(node)) {
      if (seen.has(next) || !neighbours(next).has(node)) continue;
      if (queue.length >= maxWalk) throw new Error("Review one smaller connected system at a time.");
      queue.push(next); seen.add(next);
    }
  }
  return { members, unread };
}

function nativeScope(elements: ModelState["elements"], target: PlannedSystem["target"]): {
  readonly status: CommissioningSystemReport["scopeStatus"]; readonly members: Set<string>; readonly unread: readonly string[];
} {
  const el = elements[target.systemId];
  if (!el || deleted(el) || (target.kind === "routed-system" ? el.kind !== "mep_system" : el.kind !== "service_link")) {
    return { status: "scope-unavailable", members: new Set<string>(), unread: target.kind === "routed-system" ? target.anchorRunIds : [] };
  }
  if (target.kind === "routed-system") {
    unique(target.anchorRunIds, "route anchor");
    const { members, unread } = routedNativeMembers(elements, target.systemId, target.anchorRunIds);
    return { status: members.size ? "declared-connected-routes" : "scope-unavailable", members, unread };
  }
  // A service link is its own native scope, not every nearby asset with the same category.
  if (el.kind !== "service_link") throw new Error("The requested service link cannot be read.");
  const ids = [el.source.elementId, ...el.members.map((member) => member.elementId), ...(el.realizedBy ?? [])];
  return { status: "declared-service-link", members: new Set(ids.filter((item) => physical(elements[item]))), unread: ids.filter((item) => !physical(elements[item])) };
}

function choose<T extends { readonly modelRevision: number; readonly source: { readonly kind: string } }>(rows: readonly T[], at: number,
  accepts: (row: T) => boolean, kind: string, carry: (row: T) => boolean = () => false): EvidenceRow<T> {
  const current = rows.filter((row) => row.modelRevision === at || (row.modelRevision < at && carry(row)));
  const typed = current.filter((row) => row.source.kind === kind);
  const eligible = typed.filter(accepts);
  if (eligible.length > 1) return { state: "conflicting", current: null, prior: rows };
  const selected = eligible[0];
  if (selected) return { state: "recorded", current: selected, prior: rows.filter((row) => row !== selected) };
  return { state: !rows.length ? "missing" : !current.length ? "stale" : !typed.length ? "wrong-document" : "blocked", current: null, prior: rows };
}

/** Review the declared handover against one exact saved model, without claiming release or physical acceptance. */
export function buildCommissioningHandover(model: Pick<ModelState, "modelId" | "revision" | "elements">, planInput: unknown,
  evidenceInput: unknown = {}, options: { readonly completeModel?: boolean } = {}): CommissioningHandover {
  const plan = planSchema.parse(planInput), recorded = evidence.parse(evidenceInput);
  if (model.modelId !== plan.modelId || model.revision !== plan.modelRevision) throw new Error("The selected handover is for a different saved model or revision. Review the current scope first.");
  unique(plan.systems.map((s) => s.id), "handover system");
  const registrations = new Set<string>();
  const requirements = new Set<string>();
  const modelRead = options.completeModel === false ? "declared-slice" : "saved-model";
  const installIndex = new Map<string, Installation[]>(), testIndex = new Map<string, TestEvidence[]>(), manualIndex = new Map<string, ManualEvidence[]>();
  for (const system of plan.systems) {
    unique(system.components.map(({ elementId }) => elementId), "component per system");
    unique(system.tests.map(({ id }) => id), "test per system");
    unique(system.manuals.map(({ id }) => id), "manual per system");
    const components = new Set(system.components.map((item) => item.elementId));
    for (const item of [
      ...system.components.map(({ elementId }) => ["install", elementId]),
      ...system.tests.map(({ id }) => ["test", id]), ...system.manuals.map(({ id }) => ["manual", id]),
    ]) requirements.add(JSON.stringify([item[0], system.id, item[1]]));
    if (requirements.size > 8_000) throw new Error("Review a smaller handover package with up to 8,000 requirements.");
    for (const test of system.tests) {
      unique(test.componentIds, "tested component");
      if (test.componentIds.some((item) => !components.has(item))) throw new Error("Every tested component must belong to the same declared handover system.");
    }
    if (system.manuals.some((manual) => !components.has(manual.componentId))) throw new Error("Every manual must name a declared component of its system.");
  }
  const addReceipt = <T extends { readonly id: string; readonly system: string }>(index: Map<string, T[]>, kind: string, key: string, entry: T) => {
    if (registrations.has(entry.id) || !requirements.has(JSON.stringify([kind, entry.system, key]))) throw new Error("Every receipt needs a unique id and a declared requirement in the same handover system.");
    registrations.add(entry.id);
    const scoped = membershipKey(entry.system, key);
    const existing = index.get(scoped);
    if (existing) existing.push(entry); else index.set(scoped, [entry]);
  };
  for (const row of recorded.installations ?? []) addReceipt(installIndex, "install", row.componentId, row);
  for (const row of recorded.tests ?? []) {
    unique(row.installations, "installed evidence reference");
    if (row.installationPins) {
      unique(row.installationPins.map((item) => item.id), "installed evidence pin");
      if (row.installationPins.length !== row.installations.length || row.installationPins.some((item) => !row.installations.includes(item.id))) {
        throw new Error("Every test installation pin must match a named installation.");
      }
    }
    addReceipt(testIndex, "test", row.testId, row);
  }
  for (const row of recorded.manuals ?? []) addReceipt(manualIndex, "manual", row.manualId, row);

  const systems = plan.systems.map((system): CommissioningSystemReport => {
    const scoped = nativeScope(model.elements, system.target);
    const declared = new Set(system.components.map((item) => item.elementId));
    const components = system.components.map((row) => {
      const basis: NativeBasis = !physical(model.elements[row.elementId]) ? "model-record-unavailable" : scoped.members.has(row.elementId) ? "in-declared-scope" :
        scoped.status === "scope-unavailable" || scoped.unread.length || modelRead === "declared-slice" ? "unverified-scope" : "outside-declared-scope";
      const componentPin = basis === "in-declared-scope" && !scoped.unread.length
        ? pinComponent(model, model.elements[row.elementId], system.target) : null;
      const result = choose(installIndex.get(membershipKey(system.id, row.elementId)) ?? [], model.revision,
        (item) => basis === "in-declared-scope" && (!item.componentPin || item.componentPin === componentPin), "installation-record",
        (item) => !!item.componentPin && item.componentPin === componentPin);
      return { ...row, basis, componentPin, currentInstallationPin: result.current ? pin(result.current) : null, ...result };
    });
    const byId = new Map(components.map((row) => [row.elementId, row.current]));
    const tests = system.tests.map((row) => {
      const installations = row.componentIds.map((id) => byId.get(id));
      const expected = new Set(installations.map((item) => item?.id));
      const exact = new Map(installations.filter((item): item is Installation => !!item).map((item) => [item.id, pin(item)]));
      const matchesPins = (item: TestEvidence) => !!item.installationPins && item.installationPins.every((entry) => exact.get(entry.id) === entry.digest);
      const result = choose(testIndex.get(membershipKey(system.id, row.id)) ?? [], model.revision,
        (item) => !expected.has(undefined) && item.installations.length === expected.size && item.installations.every((id) => expected.has(id)) &&
          installations.every((install) => !!install && install.source.date <= item.source.date) && (!item.installationPins || matchesPins(item)),
        "test-report", matchesPins);
      const state = result.current?.outcome === "pass" ? "recorded-pass" : result.current?.outcome === "fail" ? "recorded-fail" : result.current ? "inconclusive" : result.state;
      return { ...row, ...result, state };
    });
    const manuals = system.manuals.map((row) => {
      const installed = byId.get(row.componentId);
      return { ...row, ...choose(manualIndex.get(membershipKey(system.id, row.id)) ?? [], model.revision,
        (item) => !!installed && installed.id === item.installationId && (!item.installationPin || item.installationPin === pin(installed)),
        row.purpose === "operate" ? "operating-manual" : "maintenance-manual",
        (item) => !!installed && !!item.installationPin && item.installationPin === pin(installed)) };
    });
    const disciplines = [...new Set([...components, ...tests, ...manuals].map((row) => row.discipline))].sort();
    const coverage = disciplines.map((discipline): DisciplineCoverage => {
      const selected = <T extends { readonly discipline: string }>(rows: readonly T[]): T[] => rows.filter((row) => row.discipline === discipline);
      const installed = selected(components), tested = selected(tests), documented = selected(manuals);
      const outstanding = [...installed.filter((row) => row.state !== "recorded").map(({ elementId }) => `Installation: ${elementId}`),
        ...tested.filter((row) => row.state !== "recorded-pass").map(({ label }) => `Test: ${label}`),
        ...documented.filter((row) => row.state !== "recorded").map(({ label }) => `Manual: ${label}`)];
      return { discipline, installations: { declared: installed.length, recorded: installed.filter((row) => row.state === "recorded").length },
        tests: { declared: tested.length, passing: tested.filter((row) => row.state === "recorded-pass").length },
        manuals: { declared: documented.length, recorded: documented.filter((row) => row.state === "recorded").length }, outstanding };
    });
    return { id: system.id, label: system.label, target: system.target, scopeStatus: scoped.status, unreadAnchors: scoped.unread,
      unlistedNativeMembers: [...scoped.members].filter((id) => !declared.has(id)).sort(), components, tests, manuals, coverage };
  });
  const body = { modelId: model.modelId, modelRevision: model.revision, planId: plan.id, modelRead, sourceChecks: "declared_pins_only", systems } as const;
  return { ...body, sha256: sha256HexOf(canonicalize(body)) };
}
