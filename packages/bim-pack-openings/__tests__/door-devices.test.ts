/** @jest-environment node */
// Idea 367 (first step): a door's secure side, and a reader, strike, contact and REX placed by rule from its handing and
// secure side, moving when the handing flips. Made-up door; every mounting distance and height is the test's own input.
import { withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { OPENINGS_PARAMETER_SET, OPENINGS_READS, SECURE_SIDES, openings, type DoorDevices, type PlacedDevice } from "../src";
import { apply, emptyModel, level, openingsSet, setValues, wall } from "./helpers/model";

const set = openingsSet();
// W-1 runs from (0, 0) to (3000, 0), 200 thick; D-1 is 900 wide at x 1500. INWARD is +y (the wall's left normal).
const door = (values: Record<string, unknown>) => ({ type: "create_hosted", elementId: "D-1", kind: "opening", openingType: "door", mark: "D-1", hostId: "W-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 }, values });
const RH = { "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.door_handing": "RH" };
const LH = { "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH" };
const MOUNT = { reader: { alongMm: 150, heightMm: 1000 }, strike: { heightMm: 1000 }, contact: { alongMm: 100 }, rex: { alongMm: 150, heightMm: 2200 } };

const model = (values: Record<string, unknown>): ModelState => apply(set, emptyModel("openings-devices"), [level, wall("W-1", 0), door(values)]);
const devices = (m: ModelState, mounting = MOUNT): DoorDevices => withPackSet(set, () => openings.doorDevices(m, "D-1", mounting));
const placed = (d: DoorDevices) => {
  if (!d.placed) throw new Error(d.why);
  return d;
};
const xy = (d: PlacedDevice | undefined) => [d?.at, d?.x_mm, d?.y_mm, d?.height_mm];
const byKind = (d: DoorDevices) => Object.fromEntries(placed(d).devices.map((x) => [x.device, x]));

describe("the door field", () => {
  it("adds Secure side (Openings) to doors as INWARD or OUTWARD", () => {
    const f = OPENINGS_PARAMETER_SET.parameters.find((p) => p.key === "openings.secure_side");
    expect([f?.label, f?.valueType, f?.classes, f && "choices" in f ? f.choices : null]).toStrictEqual(["Secure side (Openings)", "choice", ["arch.door"], ["INWARD", "OUTWARD"]]);
    expect([...SECURE_SIDES]).toStrictEqual(["INWARD", "OUTWARD"]);
  });
});

describe("openings.doorDevices", () => {
  it("places each device by rule on a right-hand door with an inward secure side", () => {
    const d = placed(devices(model({ ...RH, "openings.secure_side": "INWARD" })));
    // Right hand: the hinge is at the +x jamb, so the latch jamb is at x 1050.
    expect([d.handing.hinge, d.latchJamb, d.secureSide.value]).toStrictEqual(["RIGHT", { x: 1050, y: 0 }, "INWARD"]);
    const k = byKind(d);
    // The reader on the free (outward, -y) face, 150 mm past the latch jamb; the REX on the secure (+y) face.
    expect(xy(k.reader)).toStrictEqual(["free", 900, -100, 1000]);
    expect(xy(k.strike)).toStrictEqual(["jamb", 1050, 0, 1000]);
    expect(xy(k.contact)).toStrictEqual(["head", 1150, 0, 2100]);
    expect(xy(k.rex)).toStrictEqual(["secure", 900, 100, 2200]);
    expect(k.reader?.from).toStrictEqual({ position: "rule: free face, past the latch jamb by the supplied offset", height: "supplied" });
    expect(k.contact?.from.height).toBe("the door's height (head of the opening)");
  });

  it("moves the reader, strike, contact and REX to the other jamb when the handing flips", () => {
    const right = byKind(devices(model({ ...RH, "openings.secure_side": "INWARD" })));
    const left = byKind(devices(model({ ...LH, "openings.secure_side": "INWARD" })));
    expect(xy(left.reader)).toStrictEqual(["free", 2100, -100, 1000]);
    expect(xy(left.strike)).toStrictEqual(["jamb", 1950, 0, 1000]);
    expect(xy(left.contact)).toStrictEqual(["head", 1850, 0, 2100]);
    expect(xy(left.rex)).toStrictEqual(["secure", 2100, 100, 2200]);
    for (const kind of ["reader", "strike", "contact", "rex"]) expect(left[kind]?.x_mm).not.toBe(right[kind]?.x_mm);
    // Flipping the stored operation of the same door moves them the same way.
    const flipped = apply(set, model({ ...RH, "openings.secure_side": "INWARD" }), [setValues(["D-1"], LH)]);
    expect(byKind(devices(flipped))).toStrictEqual(left);
  });

  it("swaps the reader and the REX to the other faces when the secure side flips", () => {
    const k = byKind(devices(model({ ...RH, "openings.secure_side": "OUTWARD" })));
    expect([xy(k.reader), xy(k.rex)]).toStrictEqual([
      ["free", 900, 100, 1000],
      ["secure", 900, -100, 2200],
    ]);
  });

  it("leaves a mounting not given as null and says so, and places no face device without a secure side", () => {
    const k = byKind(devices(model({ ...RH, "openings.secure_side": "INWARD" }), {} as typeof MOUNT));
    expect(xy(k.reader)).toStrictEqual(["free", null, null, null]);
    expect(k.reader?.from).toStrictEqual({ position: "free face at the latch jamb; distance along not given: supply mounting.alongMm", height: "not given: supply mounting.heightMm" });
    expect(xy(k.strike)).toStrictEqual(["jamb", 1050, 0, null]);
    const none = placed(devices(model(RH)));
    expect([none.secureSide, none.notes]).toStrictEqual([{ value: null, from: "not written" }, ["No secure side written, so the reader and the REX aren't placed: set Secure side (Openings)."]]);
    expect(none.devices.filter((x) => x.device === "reader" || x.device === "rex").map(xy)).toStrictEqual([
      [null, null, null, 1000],
      [null, null, null, 2200],
    ]);
  });

  it("doesn't place devices on a pair, a sliding door or an element that isn't a door", () => {
    expect(devices(model({ "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING", "openings.secure_side": "INWARD" }))).toStrictEqual({ elementId: "D-1", placed: false, why: "a pair isn't placed in this step" });
    expect(devices(model({ "architecture.door_operation": "SLIDING_TO_LEFT", "openings.secure_side": "INWARD" }))).toStrictEqual({ elementId: "D-1", placed: false, why: "only a single leaf that swings one way is placed in this step" });
    expect(withPackSet(set, () => openings.doorDevices(model(RH), "W-1"))).toStrictEqual({ elementId: "W-1", placed: false, why: "W-1 isn't a door" });
  });
});

describe("the openings.door_devices read", () => {
  const read = OPENINGS_READS.find((r) => r.id === "openings.door_devices");
  it("returns the entry point's result and refuses a negative mounting", () => {
    const m = model({ ...RH, "openings.secure_side": "INWARD" });
    expect(withPackSet(set, () => read?.run(m, { elementId: "D-1", mounting: MOUNT }))).toStrictEqual(devices(m));
    expect(withPackSet(set, () => read?.run(m, { elementId: "D-1", mounting: { reader: { alongMm: -1 } } }))).toMatchObject({ refused: expect.stringContaining("mounting.reader.alongMm") });
  });
});
