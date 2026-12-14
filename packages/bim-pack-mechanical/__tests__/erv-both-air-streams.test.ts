/**
 * @jest-environment node
 *
 * An ERV counts in both air streams (idea #25 from Mike's idea bank). Before
 * this change a part had one air role and exhaust was read first, so an ERV
 * with 1,000 cfm of outdoor air and 1,200 cfm of exhaust counted as 1,200 cfm
 * of exhaust only: the building read −1,200 cfm instead of −200, and the
 * outdoor air vanished. The outdoor-air-only unit and the exhaust-only fan are
 * the controls: they read as before.
 */
import { to } from "@permitzip/bim-units";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { fieldProviderRegistry, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { partAirOf, partAirStreamsOf, pressurizationOf } from "../src";
import { KITCHEN_EXHAUST_FAN, PressurizationBuilding } from "../../bim-kernel/__tests__/m1-fixtures";


const IN = 25.4;
const num = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "cfm" });

/** An ERV: outdoor air in through a hood and supplied to the rooms; room air drawn back and sent out as exhaust. No return connector. */
const ERV: PartTypeDefinition = {
  familyName: "Energy recovery ventilator",
  typeName: "1,000 cfm OA / 1,200 cfm EX",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [num("outdoor_cfm", "Outdoor airflow"), num("exhaust_cfm", "Exhaust airflow"), { name: "serves_zone", label: "Serves zone", kind: "text" }],
  connectors: [
    { id: "oa", label: "Outdoor air", domain: "duct", systemKind: "outside_air", position: [-400, 0, 300], direction: [-1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "outdoor_cfm" }, flowDirection: "in", intake: "hood" },
    { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", position: [-200, 0, 0], direction: [0, 0, -1], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "outdoor_cfm" } },
    { id: "ea_in", label: "Exhaust from rooms", domain: "duct", systemKind: "exhaust_air", position: [200, 0, 0], direction: [0, 0, -1], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "exhaust_cfm" } },
    { id: "ea_out", label: "Exhaust out", domain: "duct", systemKind: "exhaust_air", position: [400, 0, 300], direction: [1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "exhaust_cfm" }, flowDirection: "out" },
  ],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [900, 900, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [900, 900] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

/** The outdoor-air-only control: a unit with a return, so its outdoor air is outdoor air. */
const OA_UNIT: PartTypeDefinition = {
  ...ERV,
  familyName: "Outdoor air unit",
  typeName: "1,000 cfm",
  instanceParams: [num("outdoor_cfm", "Outdoor airflow")],
  connectors: [
    { id: "oa", label: "Outdoor air", domain: "duct", systemKind: "outside_air", position: [-400, 0, 300], direction: [-1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "outdoor_cfm" }, flowDirection: "in", intake: "hood" },
    { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", position: [200, 0, 0], direction: [0, 0, -1], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "outdoor_cfm" } },
  ],
};

const cfm = (q: Parameters<typeof to>[0] | null | undefined) => (q === null || q === undefined ? null : Math.round(to(q, "cfm")));

function zoneWith(b: PressurizationBuilding, partIds: readonly string[]): void {
  b.ok({ type: "create_space", spaces: [{ spaceId: "sp-bays", number: "110", name: "Bays", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 6000 }, { x: 0, y: 6000 }] }] });
  b.ok({ type: "create_zone", zoneId: "z-bays", name: "Bays", purpose: "ventilation", spaceIds: ["sp-bays"] });
  for (const id of partIds) b.ok({ type: "set_parameters", id, scope: "instance", values: { serves_zone: "Bays" } });
}

describe("an ERV counts in both air streams", () => {
  it("1,000 cfm outdoor air in and 1,200 cfm exhaust out: the building nets −200 cfm, one line per stream", () => {
    const b = new PressurizationBuilding();
    b.place("erv1", "type-erv", ERV, "ERV-1", { outdoor_cfm: 1000, exhaust_cfm: 1200 });
    const part = b.head.elements.erv1;
    if (part?.kind !== "part") throw new Error("Missing ERV");
    expect(partAirOf(b.head.elements, part)?.role).toBe("exhaust");
    expect(partAirStreamsOf(b.head.elements, part).map((stream) => stream.role)).toEqual(["exhaust", "outdoor_air"]);
    const r = pressurizationOf(b.head.elements);
    expect(r.building.balance.status).toBe("complete");
    expect(cfm(r.building.balance.status === "complete" ? r.building.balance.net : null)).toBe(-200);
    expect(cfm(r.building.subtotals?.outdoorAir)).toBe(1000);
    expect(cfm(r.building.subtotals?.exhaust)).toBe(1200);
    expect(cfm(r.building.subtotals?.makeupAir)).toBe(0);
    expect(r.contributors.map((c) => ({ id: c.id, partId: c.partId, role: c.role, side: c.side, cfm: cfm(c.value), via: c.via }))).toEqual([
      { id: "erv1:exhaust", partId: "erv1", role: "exhaust", side: "out", cfm: 1200, via: "exhaust_cfm" },
      { id: "erv1:outdoor_air", partId: "erv1", role: "outdoor_air", side: "in", cfm: 1000, via: "outdoor_cfm" },
    ]);
    expect(r.building.text).toBe("net −200 cfm: negative (target positive, NOT met)");
    // Its outdoor air is outdoor air, not untempered makeup air: no makeup-air load line.
    expect(r.heat).toEqual([]);
  });

  it("counts a combined makeup and exhaust unit's heating load once", () => {
    const b = new PressurizationBuilding();
    const combined = { ...ERV, instanceParams: [...ERV.instanceParams, num("makeup_air_cfm", "Makeup airflow")] };
    b.place("combined", "type-combined", combined, "MA-1", { makeup_air_cfm: 1000, outdoor_cfm: 1000, exhaust_cfm: 1200 });
    const report = pressurizationOf(b.head.elements);
    expect(report.contributors.map((c) => c.role)).toEqual(["exhaust", "makeup_air"]);
    expect(report.heat.map((h) => h.partId)).toEqual(["combined"]);
  });

  it("the controls: outdoor air only reads +1,000, exhaust only reads −1,200, as before", () => {
    const oa = new PressurizationBuilding();
    oa.place("oau1", "type-oau", OA_UNIT, "OAU-1", { outdoor_cfm: 1000 });
    const ro = pressurizationOf(oa.head.elements);
    expect(ro.contributors.map((c) => ({ id: c.id, role: c.role, cfm: cfm(c.value) }))).toEqual([{ id: "oau1", role: "outdoor_air", cfm: 1000 }]);
    expect(cfm(ro.building.balance.status === "complete" ? ro.building.balance.net : null)).toBe(1000);

    const ex = new PressurizationBuilding();
    ex.place("kef1", "type-kef", KITCHEN_EXHAUST_FAN, "KEF-1", { exhaust_cfm: 1200 });
    const rx = pressurizationOf(ex.head.elements);
    expect(rx.contributors.map((c) => ({ id: c.id, role: c.role, cfm: cfm(c.value) }))).toEqual([{ id: "kef1", role: "exhaust", cfm: 1200 }]);
    expect(cfm(rx.building.balance.status === "complete" ? rx.building.balance.net : null)).toBe(-1200);
  });

  it("per zone: an ERV serving the bays makes them −200 cfm, and with an outdoor-air unit beside it +800", () => {
    const b = new PressurizationBuilding();
    b.place("erv1", "type-erv", ERV, "ERV-1", { outdoor_cfm: 1000, exhaust_cfm: 1200 });
    zoneWith(b, ["erv1"]);
    const bays = () => pressurizationOf(b.head.elements).zones.find((z) => z.zoneId === "z-bays");
    expect(bays()?.text).toBe("net −200 cfm: negative");
    b.place("oau1", "type-oau", OA_UNIT, "OAU-1", { outdoor_cfm: 1000 });
    const r = pressurizationOf(b.head.elements);
    expect(cfm(r.building.balance.status === "complete" ? r.building.balance.net : null)).toBe(800);
  });

  it("an ERV with no exhaust airflow typed gives no net and says which stream is missing", () => {
    const b = new PressurizationBuilding();
    b.place("erv1", "type-erv", ERV, "ERV-1", { outdoor_cfm: 1000 });
    const r = pressurizationOf(b.head.elements);
    expect(r.building.balance.status).toBe("incomplete");
    expect(r.building.text).toBe("No net yet: ERV-1 has no exhaust airflow (exhaust_cfm). Type it in Properties.");
  });

  it("the equipment field and the calc read both streams", () => {
    const b = new PressurizationBuilding();
    b.place("erv1", "type-erv", ERV, "ERV-1", { outdoor_cfm: 1000, exhaust_cfm: 1200 });
    const role = fieldProviderRegistry().field("mep.mechanical_equipment", "pressurization.role");
    expect(role?.read?.(b.el("erv1"), { elements: b.head.elements })).toBe("Exhaust and outdoor air");
    const run = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: { scope: "model" }, model: b.head });
    if (!run.ok) throw new Error(run.reason);
    const value = (key: string) => run.run.values.find((v) => v.key === key)?.value;
    expect(value("building_net_cfm")).toBe(-200);
    expect(value("building_outdoor_cfm")).toBe(1000);
    expect(value("building_exhaust_cfm")).toBe(1200);
    expect(run.run.steps.map((s) => s.detail)).toEqual(expect.arrayContaining(["Exhaust −1,200 cfm (from exhaust_cfm; in no zone, counted for the building only)", "Outdoor air +1,000 cfm (from outdoor_cfm; in no zone, counted for the building only)"]));
  });
});
