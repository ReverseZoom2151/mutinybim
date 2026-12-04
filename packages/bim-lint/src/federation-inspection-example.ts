// SPDX-License-Identifier: Apache-2.0
import {
  asRevision, DEFAULT_SETTINGS, executeCommand, prepareFederationMilestone, sha256HexOf, withUpgradePolicy,
  type Command, type FederationPlan, type FederationSource, type ModelState,
} from "@permitzip/bim-kernel";

function authored(modelId: string, commands: readonly Command[], trackRevisions = false): ModelState {
  return withUpgradePolicy(() => true, () => {
    let head: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of [{ type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 } as const, ...commands]) {
      const next = executeCommand(head, command);
      if (!next.ok) throw new Error(next.error.message);
      head = trackRevisions ? { ...next.model, revision: asRevision(head.revision + 1) } : next.model;
    }
    return head;
  });
}

/** Fully synthetic fixture for the local playback dialog and the worked script. */
export function federationInspectionExample() {
  const arch = authored("inspection-sample-architecture", [
    { type: "create_element", kind: "wall", elementId: "wall", levelId: "ground", size: { thicknessMm: 200, heightMm: 2500 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 2200, y: 0 } } },
    { type: "place_underlay", underlayId: "plan-a", levelId: "ground",
      source: { format: "pdf", provider: "sample", ref: "floor-plan-rev03", page: 1, name: "Synthetic dated floor plan" } },
    { type: "calibrate_underlay", underlayId: "plan-a", calibration: { method: "two_points", distanceMm: 1000, a: { x: 0, y: 0 }, b: { x: 1000, y: 0 } } },
  ]);
  const box = (partId: string, x: number, y: number): Command => ({ type: "place_part", partId, typeId: "sample-unit", levelId: "ground",
    position: { x, y }, offsetMm: 300, mark: partId });
  const equipment = authored("inspection-sample-equipment", [
    { type: "save_part_types", label: "Sample coordination cabinet", types: [{ typeId: "sample-unit", definition: {
      familyName: "Sample cabinet", typeName: "Training only", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 120, 400] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 120] }], connectors: [], tagFields: [],
      source: { kind: "builtin", libraryVersion: "federation-example" },
    } }] },
    box("unit-overlap", 500, 160), box("unit-nearby", 1300, 260), box("unit-linked", 1800, 160),
  ]);
  const third = authored("inspection-sample-structure", [
    { type: "create_element", kind: "wall", elementId: "third-wall", levelId: "ground", size: { thicknessMm: 250, heightMm: 2200 },
      placement: { kind: "line", start: { x: 0, y: 300 }, end: { x: 1500, y: 300 } } },
  ]);
  const source = (id: string, discipline: string, model: ModelState, translationMm: [number, number, number]): FederationSource => ({
    id, modelId: model.modelId, revision: model.revision, contentSha256: sha256HexOf(new TextEncoder().encode(JSON.stringify(model))),
    discipline, registration: { coordinateSetupId: `sample-setup-${id}`, translationMm, rotationDeg: 0 },
  });
  const earlier: FederationPlan = { projectId: "synthetic-federated-review", frameId: "sample-grid-mm", milestoneId: "rough-layout", reviewedOn: "2027-01-13",
    sources: [source("arch", "Architecture", arch, [0,0,0]), source("equipment", "Mechanical", equipment, [0,-80,0]),
      source("structure", "Structure", third, [0,0,0])],
    members: [
      { id: "arch-wall", sourceId: "arch", elementId: "wall", state: "reviewed", reviewRef: "sample-layout-review" },
      { id: "arch-plan", sourceId: "arch", elementId: "plan-a", state: "linked" },
      { id: "equipment-overlap", sourceId: "equipment", elementId: "unit-overlap", state: "provisional" },
      { id: "equipment-near", sourceId: "equipment", elementId: "unit-nearby", state: "provisional" },
      { id: "structure-missing", sourceId: "structure", elementId: "third-wall", state: "linked" },
    ],
    activities: [{ id: "layout", title: "Verify selected plan and equipment", memberIds: ["arch-wall","arch-plan","equipment-overlap","equipment-near","structure-missing"],
      start: "2027-01-10", finish: "2027-01-17" }],
    observations: [{ memberId: "arch-wall", date: "2027-01-12", state: "in-progress", evidenceRef: "sample-observation-01" }],
  };
  const earlierMilestone = prepareFederationMilestone(earlier);
  const milestone = prepareFederationMilestone({ ...earlier, milestoneId: "coordination-review", reviewedOn: "2027-01-20",
    members: [...earlier.members, { id: "equipment-linked", sourceId: "equipment", elementId: "unit-linked", state: "linked" }],
    activities: [...earlier.activities, { id: "linked-only", title: "Check provisional vendor envelope", memberIds: ["equipment-linked"],
      start: "2027-01-18", finish: "2027-01-25" }],
  }, earlierMilestone);
  return { earlier: earlierMilestone, milestone, snapshots: [{ sourceId: "arch", nativeJson: JSON.stringify(arch) },
    { sourceId: "equipment", nativeJson: JSON.stringify(equipment) }] };
}

/** Separate authored sources with a non-identity registration and one unavailable peer. */
export function federatedServiceClearanceExample() {
  const wall: Command = { type: "create_element", kind: "wall", elementId: "wall", levelId: "ground",
    size: { thicknessMm: 200, heightMm: 4000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } };
  const structure = authored("clearance-sample-structure", [wall], true);
  const notSupplied = authored("clearance-sample-unavailable", [wall], true);
  type Route = Extract<Command, { type: "route_run" }>;
  const duct = (idPrefix: string, y: number, size: Route["size"]): Route => ({
    type: "route_run", idPrefix, levelId: "ground", domain: "duct", elevationMm: 2800,
    system: { id: "supplies", kind: "supply_air", name: "Synthetic supply duct" }, size,
    points: [{ x: 3000, y }, { x: 9000, y }],
  });
  const rect = { shape: "rect", width: 400, height: 200 } as const;
  const mechanical = authored("clearance-sample-mechanical", [
    duct("clash", 2600, rect), duct("gap", 5240, rect), duct("round", 3800, { shape: "round", diameter: 200 }),
  ], true);
  const json = (model: ModelState) => JSON.stringify(model);
  const source = (id: string, model: ModelState, discipline: string,
    translationMm: readonly [number, number, number], rotationDeg: number): FederationSource => ({
    id, modelId: model.modelId, revision: model.revision, contentSha256: sha256HexOf(new TextEncoder().encode(json(model))),
    discipline, registration: { coordinateSetupId: `clearance-synthetic-${id}`, translationMm: [...translationMm], rotationDeg },
  });
  const plan: FederationPlan = { projectId: "synthetic-service-clearance", frameId: "coordination-demo-mm", milestoneId: "services-review",
    reviewedOn: "2027-01-20", sources: [
      source("structure", structure, "Structure", [6000, 2000, 500], 90),
      source("services", mechanical, "Mechanical", [0, 0, 0], 0),
      source("missing", notSupplied, "Architecture", [6000, 2000, 500], 90),
    ], members: [
      { id: "linked-wall", sourceId: "structure", elementId: "wall", state: "linked" },
      { id: "crossing-duct", sourceId: "services", elementId: "clash-s1", state: "reviewed", reviewRef: "synthetic-mechanical-review" },
      { id: "near-duct", sourceId: "services", elementId: "gap-s1", state: "provisional" },
      { id: "round-bounds", sourceId: "services", elementId: "round-s1", state: "provisional" },
      { id: "missing-wall", sourceId: "missing", elementId: "wall", state: "linked" },
    ], activities: [], observations: [] };
  const earlier = prepareFederationMilestone({ ...plan, milestoneId: "service-layout", reviewedOn: "2027-01-14",
    members: plan.members.filter((member) => member.id !== "near-duct") });
  return { earlier, milestone: prepareFederationMilestone(plan, earlier),
    snapshots: [{ sourceId: "structure", nativeJson: json(structure) }, { sourceId: "services", nativeJson: json(mechanical) }] };
}
