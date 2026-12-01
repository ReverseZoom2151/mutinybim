/**
 * @jest-environment node
 *
 * Follow-ups to #285, reported by @5hyycjb77y from a fire-station model:
 *  - A fixture discharging into a one-storey stack that goes on up through the roof as a stack vent
 *    is stack-vented (IPC 910 / 913). The trap check never accepted it.
 *  - A fitting on a fixture's vent port is not a vent by itself: only a vent pipe beyond it vents the trap.
 */
import { DEFAULT_SETTINGS, elementsOfKind, planCommit, withUpgradePolicy, type Command, type ModelState, type ParamDef, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { checkAllPlumbingVenting, checkTrapVenting } from "../src/checks/venting";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const NOW = "2026-12-01T00:00:00.000Z";

/** A fixture: waste straight down at its centre, vent port straight up from its top, 400 mm tall. */
function fixtureType(familyName: string, dfu: number | undefined, wasteIn: number): PartTypeDefinition {
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: dfu === undefined ? [] : [numParam("dfu", "DFU")],
    typeValues: dfu === undefined ? {} : { dfu },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: wasteIn * IN, flowDirection: "out" },
      { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 0, 400], direction: [0, 0, 1], shape: "round", diameter: 1.25 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

let seq = 0;

/** A one-storey building: a single level at 0 and nothing above it but the roof. */
class OneStoreyBuilding {
  head: ModelState = { modelId: "one-storey-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }

  ok(command: Command): ModelState {
    seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(this.head, [], { idempotencyKey: `one-storey-${seq}-key`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command }, () => NOW),
    );
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    this.head = d.model;
    return this.head;
  }
}

class TwoStoreyBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

/**
 * The stack: a 3" sanitary stack from the building drain 2 ft under the slab up to `topFt`, with the
 * building drain leaving its foot. A lavatory and a kitchen sink, each with no vent pipe of its own,
 * drop from their traps inside the wall and run over into the stack, 1-1/2 ft and 1 ft above the floor. With `ventToRoof`, a full-size 3" vent
 * carries on from the top of the stack up through the roof at 16 ft.
 */
function stackVentedRoom(b: { ok(command: Command): ModelState }, topFt: number, ventToRoof: boolean): void {
  b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: topFt * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
  if (ventToRoof) {
    b.ok({ type: "route_run", idPrefix: "vtr", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: topFt * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: 16 * FT }] });
  }
  b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25), levelId: "lvl-1", position: { x: -4 * FT, y: 0 }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
  b.ok({ type: "route_run", idPrefix: "lav-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 1.5 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: -4 * FT, y: 0, elevationMm: 1.5 * FT }, { x: 0, y: 0, elevationMm: 1.5 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
  b.ok({ type: "place_part", partId: "ks-1", typeId: "pt-ks", partType: fixtureType("Kitchen Sink", 2, 1.5), levelId: "lvl-1", position: { x: 0, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "KS-1", values: {} });
  b.ok({ type: "route_run", idPrefix: "ks-br", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: "ks-1", connectorId: "waste" }, points: [{ x: 0, y: 4 * FT, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
}

const trapFindingsOn = (model: ModelState): string[] =>
  checkTrapVenting(model)
    .filter((f) => f.code === "unvented_fixture_trap")
    .map((f) => f.anchorId)
    .sort();

describe("trap-vent-check: a one-storey stack vent through the roof vents the fixtures draining into it", () => {
  it("a story-high stack in a one-storey building, carrying on up through the roof as a vent: no unvented trap", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, true); // 8 ft of stack (2.4 m), past the 1.8 m a short drain is read as
    expect(trapFindingsOn(b.head)).toEqual([]);
    // The stack is sized for both fixtures and its vent is full size: the venting checks pass the whole room.
    expect(checkAllPlumbingVenting(b.head)).toEqual([]);
  });

  it("a short stack (under 1.8 m) whose vent rises through the roof: no unvented trap", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 3, true); // 5 ft of stack (1.5 m)
    expect(trapFindingsOn(b.head)).toEqual([]);
  });

  it("the same stack with no vent above it still leaves both traps unvented", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, false);
    expect(trapFindingsOn(b.head)).toEqual(["ks-1", "lav-1"]);
  });

  it("a stack vent over a stack that also takes a floor above does not vent the lower floor's fixtures", () => {
    const b = new TwoStoreyBuilding();
    stackVentedRoom(b, 10, true);
    // A Level 2 lavatory drains into the same stack 2 ft below its floor.
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-2", position: { x: -4 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-2", values: {} });
    b.ok({ type: "route_run", idPrefix: "lav2-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 9 * FT, system: SAN, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x: -4 * FT, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 9 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
    const flagged = trapFindingsOn(b.head);
    expect(flagged).toContain("lav-1");
    expect(flagged).toContain("ks-1");
  });
});

describe("trap-vent-check: a fitting on the vent port is not a vent by itself", () => {
  /** A lavatory draining to a 1-1/2" branch, with a 1-1/2" vent (a reducer on its 1-1/4" vent port) up and over 3 ft. */
  function ventedLavatory(): OneStoreyBuilding {
    const b = new OneStoreyBuilding();
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 0, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }] });
    b.ok({ type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 4 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, points: [{ x: 0, y: 0, elevationMm: 4 * FT }, { x: 3 * FT, y: 0, elevationMm: 4 * FT }] });
    return b;
  }

  it("a reducer on the vent port leading on to a vent pipe vents the trap", () => {
    const b = ventedLavatory();
    const lav = b.head.elements["lav-1"];
    expect(lav?.kind === "part" ? lav.links?.v?.elementId : undefined).toBe("v-f2");
    expect(b.head.elements["v-f2"]?.kind).toBe("run_fitting");
    expect(trapFindingsOn(b.head)).toEqual([]);
  });

  it("the reducer left on the vent port after its vent pipe is deleted does not vent the trap", () => {
    const b = ventedLavatory();
    const ventPipes = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("v-")).map((s) => s.id);
    b.ok({ type: "delete_elements", ids: ventPipes, policy: "disconnect" });
    // The reducer is still on the port, joined to nothing else.
    expect(b.head.elements["v-f2"]?.kind).toBe("run_fitting");
    expect(trapFindingsOn(b.head)).toEqual(["lav-1"]);
  });
});
