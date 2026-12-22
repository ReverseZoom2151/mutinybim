/**
 * @jest-environment node
 *
 * A part mounted on another part (`PartHost` kind `part`): a card reader on a
 * site bollard. It stands at an offset in the bollard's frame and follows
 * when the bollard moves, turns or rises; moved on its own it stays mounted
 * where it now is; with the bollard gone its host is reported missing.
 */
import { DEFAULT_SETTINGS, executeCommand, hostState, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PartTypeDefinition } from "../src";

const BOLLARD: PartTypeDefinition = {
  familyName: "Site Bollard",
  typeName: "150 dia x 1000",
  typeMark: "B-1",
  category: "generic",
  geometry: [{ kind: "box", center: [0, 0, 500], size: [150, 150, 1000] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 75 }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

const READER: PartTypeDefinition = {
  familyName: "Card Reader",
  typeName: "Proximity",
  typeMark: "CR-1",
  category: "electrical_device",
  geometry: [{ kind: "box", center: [0, 20, 60], size: [80, 40, 120] }],
  symbol: [{ kind: "rect", center: [0, 20], size: [80, 40] }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

/** The reader 75 mm out from the bollard's centre (its face), 900 mm up it. */
const ON_BOLLARD = { kind: "part", elementId: "bol-1", at: { x: 0, y: 75 }, heightMm: 900 } as const;

function run(model: ModelState, command: Command, peers = true): ModelState {
  const r = withUpgradePolicy(() => peers, () => executeCommand(model, command));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function refusal(model: ModelState, command: Command, peers = true): string {
  const r = withUpgradePolicy(() => peers, () => executeCommand(model, command));
  if (r.ok) throw new Error(`${command.type} was expected to refuse`);
  return r.error.message;
}

function site(): ModelState {
  let m: ModelState = { modelId: "part-on-part", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Site", elevationMm: 100 });
  m = run(m, { type: "save_part_types", types: [{ typeId: "pt-bollard", definition: BOLLARD }, { typeId: "pt-reader", definition: READER }] });
  m = run(m, { type: "place_part", partId: "bol-1", typeId: "pt-bollard", levelId: "L1", position: { x: 1000, y: 2000 }, offsetMm: 0, mark: "B-1" });
  return m;
}

const part = (m: ModelState, id: string) => m.elements[id] as PartInstance;

describe("a part mounted on another part", () => {
  it("place_part puts the reader on the bollard, at the offset in the bollard's frame", () => {
    const m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1000, y: 2075 }, offsetMm: 900, rotationDeg: 0, host: ON_BOLLARD });
    expect(hostState(m, part(m, "cr-1"))).toMatchObject({ status: "seated", label: "Mounted on part B-1" });
  });

  it("follows when the bollard moves, turns and rises", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "move_elements", ids: ["bol-1"], delta: { x: 500, y: -250 }, dzMm: 150 });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1500, y: 1825 }, offsetMm: 1050, rotationDeg: 0 });
    m = run(m, { type: "rotate_elements", ids: ["bol-1"], angleDeg: 90 });
    // The bollard's +Y face now looks west: the reader is 75 mm west of its centre and turned with it.
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1425, y: 1750 }, rotationDeg: 90 });
    expect(hostState(m, part(m, "cr-1")).status).toBe("seated");
  });

  it("moved on its own, the reader stays mounted where it now is", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "move_elements", ids: ["cr-1"], delta: { x: 0, y: 25 } });
    expect(part(m, "cr-1").host).toEqual({ ...ON_BOLLARD, at: { x: 0, y: 100 } });
    m = run(m, { type: "move_elements", ids: ["bol-1"], delta: { x: 100, y: 0 } });
    expect(part(m, "cr-1").position).toEqual({ x: 1100, y: 2100 });
  });

  it("set_part_host mounts a free part on the bollard; deleting the bollard leaves its host missing", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1" });
    m = run(m, { type: "set_part_host", ids: ["cr-1"], host: ON_BOLLARD });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1000, y: 2075 }, offsetMm: 900 });
    m = run(m, { type: "delete_elements", ids: ["bol-1"], policy: "disconnect" });
    expect(hostState(m, part(m, "cr-1"))).toMatchObject({ status: "missing", label: "Its host part bol-1 (deleted) is gone" });
  });

  it("refuses to mount an existing carrier and distinguishes live parts from line hosts", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "place_part", partId: "bol-2", typeId: "pt-bollard", levelId: "L1", position: { x: 3000, y: 0 }, mark: "B-2" });
    expect(refusal(m, { type: "set_part_host", ids: ["bol-1"], host: { ...ON_BOLLARD, elementId: "bol-2" } })).toContain("already carries CR-1");
    expect(refusal(m, { type: "set_part_host", ids: ["cr-1"], host: { kind: "element", elementId: "bol-1", stationMm: 0 } })).toContain('host kind "part"');
  });

  it("refuses a host that isn't a placed part, a chain of mounts, and an older model server", () => {
    let m = site();
    m = run(m, { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 4000 });
    expect(refusal(m, { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host: { ...ON_BOLLARD, elementId: "L2" } })).toMatch(/There is no placed part L2 to mount/);
    m = run(m, { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    expect(refusal(m, { type: "place_part", partId: "pb-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "PB-1", host: { ...ON_BOLLARD, elementId: "cr-1" } })).toMatch(/PB-1 can't mount on CR-1: that part is itself mounted on bol-1\. Mount it on bol-1 instead/);
    expect(refusal(m, { type: "place_part", partId: "pb-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "PB-1", host: ON_BOLLARD }, false)).toMatch(/older version/);
  });
});

describe("mounting on a native point component", () => {
  const post: Command = { type: "create_element", kind: "component", elementId: "post", label: "Pedestal", levelId: "L1", baseOffsetMm: 100,
    placement: { kind: "point", position: { x: 1000, y: 2000 }, rotationDeg: 90 } };
  const host = { ...ON_BOLLARD, kind: "point_component", elementId: "post" } as const;
  const place = { type: "place_part", partId: "reader", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host } as const;
  it("uses the component frame and retains the mount kind after moving the reader", () => {
    let m = run(run(site(), post), place);
    expect(part(m, "reader")).toMatchObject({ position: { x: 925, y: 2000 }, offsetMm: 1000, rotationDeg: 90, host });
    m = run(m, { type: "move_elements", ids: ["reader"], delta: { x: 0, y: 50 } });
    m = run(m, { type: "move_elements", ids: ["post"], delta: { x: 100, y: 0 } });
    expect(part(m, "reader")).toMatchObject({ position: { x: 1025, y: 2050 }, host: { ...host, at: { x: 50, y: 75 } } });
    expect(hostState(m, part(m, "reader"))).toMatchObject({ status: "seated", label: "Mounted on component Pedestal" });
  });

  it("guides a misplaced line or slab reference to a point mount on an existing device", () => {
    const m = run(run(site(), post), { ...place, host: ON_BOLLARD });
    for (const wrong of [{ kind: "element", elementId: "post", stationMm: 0 }, { kind: "slab", elementId: "post" }] as const) {
      expect(refusal(m, { type: "set_part_host", ids: ["reader"], host: wrong })).toContain('"point_component"');
    }
    const mounted = run(m, { type: "set_part_host", ids: ["reader"], host });
    expect(part(mounted, "reader")).toMatchObject({ host, position: { x: 925, y: 2000 }, offsetMm: 1000 });
  });

  it("requires a point component and the distinct protocol feature", () => {
    const m = run(site(), post);
    expect(refusal(m, { ...place, host: { ...host, elementId: "bol-1" } })).toMatch(/point component/i);
    const result = withUpgradePolicy((feature) => feature !== "parts:point_component_host", () => executeCommand(m, place));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/updated server/i);
  });
});
