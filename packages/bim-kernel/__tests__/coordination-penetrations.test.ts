/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { measure } from "@permitzip/bim-units";
import {
  acceptedCoordinationOpenings, asElementId, asRevision, coordinationStanding, decideCoordinationItem,
  DEFAULT_SETTINGS, draftPenetrationRequest, reopenCoordinationItem, trackCoordinationItem,
  type CoordinationAction, type CoordinationRegisterItem, type ModelState, type PartInstance, type PartTypeElement, type PenetrationRequestSpec,
} from "../src";

const mm = (value: number) => measure("length", value, "mm");
const meta = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} });
const equipment: PartInstance = {
  ...meta("unit"), kind: "part", typeId: asElementId("part-type"), levelId: asElementId("L2"),
  position: { x: 900, y: 1200 }, rotationDeg: 0, offsetMm: 150, mark: "UNIT-1", values: {},
};
const equipmentType: PartTypeElement = {
  ...meta("part-type"), kind: "part_type",
  definition: { familyName: "Sample unit", typeName: "Training only", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
    connectors: [{ id: "in", label: "Inlet", shape: "rect", domain: "duct", systemKind: "return_air",
      width: 300, height: 200, position: [10, 0, 100], direction: [1, 0, 0] }],
    geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" } },
};
const model: ModelState = {
  modelId: "sample-interface", revision: asRevision(14), settings: DEFAULT_SETTINGS, connections: [], elements: {
    L1: { ...meta("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    L2: { ...meta("L2"), kind: "level", name: "Level 2", elevationMm: 3200 },
    wall: { ...meta("wall"), kind: "wall", wallType: "Sample wall", start: { x: 0, y: 600 }, end: { x: 4000, y: 600 },
      height: 3100, thickness: 200 },
    unit: equipment, "part-type": equipmentType,
  },
};
const spec: PenetrationRequestSpec = {
  id: "pr-1", mark: "PN-01", title: "Sample penetration", ownerId: "lead", discipline: "mechanical",
  lineageId: "main", levelId: "L1", hostId: "wall", equipmentId: "unit", inlet: { elementId: "unit", portId: "in" },
  at: { x: mm(900), y: mm(600), z: mm(2700) }, size: { kind: "rectangle", width: mm(400), height: mm(300) },
  tolerance: mm(15), requestedBy: "Sample supplier", requestedAt: "2026-12-04T00:00:00Z", reason: "Confirm the provisional equipment interface.",
  sleeveOwnerId: "sleeve-owner", firestopOwnerId: "firestop-owner",
};
const action = (item: CoordinationRegisterItem): CoordinationAction => ({ expectedBasisId: item.basisId, expectedVersion: item.version,
  decidedBy: "Sample reviewer", decidedAt: "2026-12-05T00:00:00Z", note: "Reviewed the exact sampled geometry." });

it("recomputes the inlet in the request's level and blocks stale acceptance even when only its type moved", () => {
  const pending = draftPenetrationRequest(model, spec);
  expect(pending).toMatchObject({ version: 0, decisions: [], basis: { kind: "opening", location: { atMm: { x: 900, y: 600, z: 2700 } },
    opening: { profile: { kind: "rectangle", widthMm: 400, heightMm: 300 }, interfaceRequest: { tolerance: mm(15), sleeveOwnerId: "sleeve-owner",
      firestopOwnerId: "firestop-owner", requestedBy: "Sample supplier" } } } });
  const inlet = pending.basis.inputs.find((row) => row.kind === "element" && row.port !== undefined);
  expect(inlet).toMatchObject({ elementVersion: 1, port: { id: "in", levelId: "L1", atMm: { x: 910, y: 1200, z: 3450 } } });
  expect(acceptedCoordinationOpenings([pending], pending.basis.inputs)).toEqual([]);
  const accepted = decideCoordinationItem(pending, { ...action(pending), kind: "accepted" }, pending.basis.inputs);
  expect(acceptedCoordinationOpenings([accepted], pending.basis.inputs)[0]).toMatchObject({ mark: "PN-01", acceptedBy: "Sample reviewer" });
  const unrelated = draftPenetrationRequest({ ...model, revision: asRevision(15) }, spec);
  expect(coordinationStanding(accepted, unrelated.basis.inputs).status).toBe("accepted");
  // The actual port moves 4 mm (inside the requested 15 mm); the instance record/version is unmodified.
  const movedType: PartTypeElement = { ...equipmentType, version: 2, definition: { ...equipmentType.definition,
    connectors: [{ ...equipmentType.definition.connectors[0]!, position: [14, 0, 100] }] } };
  const moved = draftPenetrationRequest({ ...model, revision: asRevision(16), elements: { ...model.elements, "part-type": movedType } }, spec);
  expect(coordinationStanding(accepted, moved.basis.inputs)).toMatchObject({ status: "stale", problems: [
    { reason: "changed", input: { elementId: "unit", elementVersion: 1, port: { id: "in" } } },
  ] });
  expect(acceptedCoordinationOpenings([accepted], moved.basis.inputs)).toEqual([]);
  const reopened = reopenCoordinationItem(accepted, moved.basis, action(accepted), moved.basis.inputs);
  expect(coordinationStanding(reopened, moved.basis.inputs).status).toBe("open");
  expect(acceptedCoordinationOpenings([reopened], moved.basis.inputs)).toEqual([]);
  expect(() => decideCoordinationItem(reopened, { ...action(accepted), kind: "accepted" }, moved.basis.inputs)).toThrow(/changed/);
  const next = decideCoordinationItem(reopened, { ...action(reopened), kind: "accepted" }, moved.basis.inputs);
  expect(acceptedCoordinationOpenings([next], moved.basis.inputs)).toHaveLength(1);
  expect(next.decisions.map((decision) => decision.kind)).toEqual(["accepted", "reopened", "accepted"]);
  expect(next.decisions[0]?.basis).toEqual(pending.basis);
});

it("requires a live named inlet, correct unit kind, and all provenance at review", () => {
  expect(() => draftPenetrationRequest(model, { ...spec, inlet: { elementId: "unit", portId: "missing" } })).toThrow(/named inlet/);
  expect(() => draftPenetrationRequest(model, { ...spec, tolerance: measure("area", 15, "m2") })).toThrow(/tolerance/);
  expect(() => draftPenetrationRequest(model, { ...spec, firestopOwnerId: "" })).toThrow(/firestop owners/);
  expect(() => draftPenetrationRequest(model, { ...spec, reason: "" })).toThrow(/requested the interface/);
  const pending = draftPenetrationRequest(model, spec);
  if (pending.basis.kind !== "opening") throw new Error("Missing opening.");
  const ordinary = { ...pending.basis, opening: { mark: pending.basis.opening.mark, host: pending.basis.opening.host, profile: pending.basis.opening.profile } };
  expect(() => reopenCoordinationItem(pending, ordinary, action(pending), pending.basis.inputs)).toThrow(/Reopen the penetration/);
  expect(() => trackCoordinationItem({ ...pending.basis, inputs: pending.basis.inputs.filter((pin) => pin.kind !== "element" || !pin.port) })).toThrow(/named inlet/);
});
