/** @jest-environment node */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptDrawingCoordinates, asRevision, DEFAULT_SETTINGS, drawingSiteAlignment,
  intakeDrawing, planCommit, siteOf, withUpgradePolicy, type Command, type DrawingCoordinateSetup, type ModelState,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { parts, units } from "@permitzip/bim-script";
import { runCadCoordinationCommand } from "../src/cad-coordination";
import { modelFileText } from "../src/model-file";

const AT = "2026-12-04T00:00:00Z";
const pt = (x: number, y: number, z = 0) => ({ x, y, z });
const line = (handle: string, layer: string, x0: number, y0: number, x1: number, y1: number, z = 0) => [
  0, "LINE", 5, handle, 8, layer, 10, x0, 20, y0, 30, z, 11, x1, 21, y1, 31, z,
];
const ring = (handle: string, layer: string, x: number, y: number, w: number, h: number) => [
  0, "LWPOLYLINE", 5, handle, 8, layer, 90, 4, 70, 1, 10, x, 20, y, 10, x + w, 20, y, 10, x + w, 20, y + h, 10, x, 20, y + h,
];

function dxf() {
  return new TextEncoder().encode([
    0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 5, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    ...line("A1", "WALL-CENTRES", 10, 20, 210, 20),
    ...line("A2", "WALL-CENTRES", 10, 50, 210, 50),
    ...line("A3", "UNKNOWN", 110, 20, 110, 40),
    ...line("A4", "WALL-CENTRES", 10, 80, 210, 80, 10),
    ...ring("B1", "SLAB-OUTLINE", 300, 60, 200, 100),
    ...ring("B2", "SLAB-OUTLINE", 600, 60, 200, 200),
    ...ring("B3", "VOID-NOT-MAPPED", 660, 100, 40, 50),
    ...line("C2", "GRID-22", 20, 230, 320, 230),
    ...line("D4", "FRAMING", 120, 180, 320, 180),
    ...line("E1", "EQUIPMENT-MARKER", 420, 200, 420, 250),
    ...line("F2", "DUCT-CENTRE", 210, 280, 420, 280),
    ...line("F3", "PIPE-CENTRE", 210, 360, 420, 360),
    ...line("F4", "GRID-BAD", 40, 390, 240, 390),
    ...line("F5", "GRID-BAD", 40, 400, 240, 400),
    0, "ARC", 5, "C1", 8, "WALL-CENTRES", 10, 150, 20, 100, 40, 25, 50, 0, 51, 90,
    0, "ENDSEC", 0, "EOF", "",
  ].join("\n"));
}

it("reviews a rotated centimetre drawing, then places only an explicitly accepted native subset", async () => {
  installFirstPartyAddOns();
  const d = await mkdtemp(join(tmpdir(), "mutiny-native-dxf-"));
  const file = (name: string) => join(d, name);
  const bytes = dxf();
  const floor = withUpgradePolicy(() => true, () => planCommit({
    modelId: "native-cad-fixture", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  }, [], { command: { type: "create_level", levelId: "upper", name: "Synthetic upper level", elevationMm: 3200 },
    baseRevision: asRevision(0), idempotencyKey: "g14-create-level", actor: { id: "local", name: "Local", kind: "human" } }, () => AT));
  if (!floor.ok) throw new Error(floor.error.message);
  const equip = parts.part("Synthetic review fan", { type: "225 mm", category: "mechanical_equipment" });
  equip.box({ length: units.mm(225), width: units.mm(225), height: units.mm(180) });
  const commands: readonly Command[] = [
    { type: "create_element_type", typeId: "review-frame", name: "W12X26", classId: "struct.beam_steel", forKinds: ["beam"],
      values: { "struct.section": "W12X26", "struct.grade": "A992" } },
    { type: "save_part_types", label: "Synthetic approved equipment type", types: [{ typeId: "review-equipment", definition: equip.build() }] },
    { type: "route_run", idPrefix: "prior-supply", levelId: "upper", domain: "duct", elevationMm: 900,
      size: { shape: "rect", width: 250, height: 150 }, system: { id: "review-supply", kind: "supply_air" },
      points: [{ x: -12000, y: 2000 }, { x: -9000, y: 2000 }] },
    { type: "route_run", idPrefix: "prior-water", levelId: "upper", domain: "pipe", elevationMm: 800,
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "review-water", kind: "domestic_cold_water" },
      points: [{ x: -12000, y: 4000 }, { x: -9000, y: 4000 }] },
  ];
  let authored = floor.model;
  for (const [i, command] of commands.entries()) {
    const result = withUpgradePolicy(() => true, () => planCommit(authored, [], {
      command, baseRevision: authored.revision, idempotencyKey: "prepare-native-parts-" + i, actor: { id: "local", name: "Local", kind: "human" },
    }, () => AT));
    if (!result.ok) throw new Error(result.error.message);
    authored = result.model;
  }
  const source = { key: "synthetic:A01", revision: "01", name: "Synthetic plans", discipline: "architecture", status: "current", format: "dxf" } as const;
  const receipt = await intakeDrawing({ source, bytes }, { async savePinnedDrawing() {} });
  const setup: DrawingCoordinateSetup = {
    frame: { modelId: floor.model.modelId, levelId: "upper" }, site: drawingSiteAlignment(siteOf(floor.model), "Synthetic datum"),
    sourceUnit: "cm", sourceOrigin: pt(10, 20), modelOriginMm: pt(1000, 2000, 3200), rotationDeg: 90, tolerance: { value: 0.1, unit: "mm" },
    controlPoints: [
      { id: "origin", source: pt(10, 20), expectedSharedMm: { eastWest: 1000, northSouth: 2000, elevation: 3200 } },
      { id: "along-x", source: pt(210, 20), expectedSharedMm: { eastWest: 1000, northSouth: 4000, elevation: 3200 } },
      { id: "along-y", source: pt(10, 120), expectedSharedMm: { eastWest: 0, northSouth: 2000, elevation: 3200 } },
    ],
  };
  expect(() => acceptDrawingCoordinates(receipt, { ...setup, sourceUnit: "mm" }, "Reviewer")).toThrow("units disagree");
  const coordinates = acceptDrawingCoordinates(receipt, setup, "Reviewer");
  const original = modelFileText(authored);
  const jsonFile = async (basename: string, content: unknown) => writeFile(file(basename), JSON.stringify(content));
  await Promise.all([
    writeFile(file("drawing.dxf"), bytes), writeFile(file("base.model.json"), original),
    jsonFile("receipt.json", receipt), jsonFile("coordinates.json", coordinates),
  ]);
  const inputs = [
    "--receipt", file("receipt.json"), "--coordinates", file("coordinates.json"), "--bytes", file("drawing.dxf"),
  ];
  const layers = [
    { layer: "WALL-CENTRES", kind: "wall", thickness: { value: 20, unit: "cm" }, height: { value: 3, unit: "m" } },
    { layer: "SLAB-OUTLINE", kind: "slab", thickness: { value: 0.15, unit: "m" } },
  ];
  async function run(action: string, ...args: string[]) {
    const out: string[] = [], err: string[] = [];
    const code = await runCadCoordinationCommand([action, file("review.cad.json"), ...args, "--json"], {
      async readFileIfExists(f) { try { return await readFile(f); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; } },
      async writeFile(f, content) { await writeFile(f, content); },
      stdout: (s) => out.push(s), stderr: (s) => err.push(s), now: () => AT,
    });
    return { code, err: err.join(" "), report: out[0] ? JSON.parse(out[0]) : null };
  }
  async function ok(action: string, ...args: string[]) {
    const result = await run(action, ...args);
    if (result.code !== 0) throw new Error(result.err);
    return result.report;
  }
  const state = async () => JSON.parse(await readFile(file("review.cad.json"), "utf8"));
  const approve = (id: string) => ["--accept", id, "--by", "Casey", "--note", "Selected centreline and independent slab only."];
  await ok("init", "--model", file("base.model.json"), ...inputs, "--underlay", "reviewed-dxf");
  const base = (await state()).model as ModelState;
  const proposal = async (select: readonly string[]) => {
    await jsonFile("map.json", { layers, select });
    return await ok("propose-native", "--mapping", file("map.json"), ...inputs);
  };

  const roster = await proposal([]);
  expect(roster).toMatchObject({ approvalId: null, applied: false, commands: [] });
  expect(roster.warnings).toContain("1 ARC entities were not read as supported model-space straight linework.");
  expect(roster.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({ localKey: "handle:A3", reason: "layer_not_mapped" }),
    expect.objectContaining({ localKey: "handle:A4", reason: "off_level" }),
    expect.objectContaining({ localKey: "handle:B2", reason: "other_outline_crosses_or_nests", detail: expect.stringContaining("handle:B3") }),
  ]));
  const blocked = await proposal(["handle:A1", "handle:B2", "handle:C1"]);
  expect(blocked.approvalId).toBeNull();
  expect(blocked.commands).toEqual([]);
  expect(blocked.candidates).toContainEqual(expect.objectContaining({ localKey: "handle:C1", reason: "feature_missing" }));

  const ready = await proposal(["handle:A1", "handle:B1"]);
  expect(ready.applied).toBe(false);
  expect((await state()).model).toEqual(base);
  expect(ready.approvalId).toMatch(/^approve-native:/);
  expect(ready.commands).toMatchObject([
    { kind: "wall", levelId: "upper", placement: { start: { x: 1000, y: 2000 }, end: { x: 1000, y: 4000 } }, size: { thicknessMm: 200, heightMm: 3000 } },
    { kind: "slab", levelId: "upper", size: { thicknessMm: 150 } },
  ]);
  expect((await proposal(["handle:B1", "handle:A1"])).approvalId).toBe(ready.approvalId);
  expect(await run("apply-native", ...approve("wrong"))).toMatchObject({ code: 1, err: expect.stringContaining("exact review ID") });
  await jsonFile("map.json", { layers, select: ["handle:A2", "handle:B1"] });
  expect(await run("apply-native", ...approve(ready.approvalId))).toMatchObject({ code: 1, err: expect.stringContaining("inputs changed") });
  expect((await state()).model).toEqual(base);

  const exact = await proposal(["handle:A1", "handle:B1"]);
  await writeFile(file("drawing.dxf"), new Uint8Array([...bytes, 10]));
  expect(await run("apply-native", ...approve(exact.approvalId))).toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
  await writeFile(file("drawing.dxf"), bytes);
  const applied = await ok("apply-native", ...approve(exact.approvalId));
  const after = await state();
  expect(applied).toMatchObject({ applied: true, revision: Number(base.revision) + 1, approval: { source: { receiptId: receipt.id, coordinateSetupId: coordinates.id }, decidedBy: "Casey" } });
  for (const [id, record] of Object.entries(base.elements)) expect(after.model.elements[id]).toEqual(record);
  const placed = applied.approval.created.map((row: { elementId: string }) => after.model.elements[row.elementId]);
  expect(placed[0]).toMatchObject({ kind: "wall", start: { x: 1000, y: 2000 }, end: { x: 1000, y: 4000 }, thickness: 200, height: 3000, placement: { levelId: "upper" } });
  expect(placed[1]).toMatchObject({ kind: "slab", outline: [{ x: 600, y: 4900 }, { x: 600, y: 6900 }, { x: -400, y: 6900 }, { x: -400, y: 4900 }], thickness: 150, placement: { offsetMm: 0, levelId: "upper" } });
  expect(Object.keys(after.model.elements)).toHaveLength(Object.keys(base.elements).length + 2);
  expect(after.nativeApprovals).toEqual([applied.approval]);
  expect(await run("apply-native", ...approve(exact.approvalId))).toMatchObject({ code: 1 });
  expect((await proposal(["handle:A1"])).candidates).toContainEqual(expect.objectContaining({ localKey: "handle:A1", reason: "already_present" }));
  const extended = [
    { layer: "GRID-22", kind: "grid", label: "22" },
    { layer: "FRAMING", kind: "frame_member", typeId: "review-frame", topOffset: { value: 15, unit: "cm" } },
    { layer: "EQUIPMENT-MARKER", kind: "equipment", partTypeId: "review-equipment", baseOffset: { value: 0.25, unit: "m" } },
    { layer: "DUCT-CENTRE", kind: "route", systemId: "review-supply", centerOffset: { value: 90, unit: "cm" },
      section: { shape: "rectangular_duct", width: { value: 25, unit: "cm" }, height: { value: 150, unit: "mm" } } },
    { layer: "PIPE-CENTRE", kind: "route", systemId: "review-water", centerOffset: { value: 0.8, unit: "m" },
      section: { shape: "round_pipe", nominal: { value: 1, unit: "in" }, material: "copper" } },
    { layer: "GRID-BAD", kind: "grid", label: "R" },
  ];
  const extendedPlan = async (select: readonly string[], maps: unknown = extended) => {
    await jsonFile("map.json", { layers: maps, select });
    return await ok("propose-native", "--mapping", file("map.json"), ...inputs);
  };
  expect((await extendedPlan(["handle:F4"])).candidates).toContainEqual(expect.objectContaining({ localKey: "handle:F4", reason: "grid_label_repeated" }));
  const withoutType = extended.map((map) => map.kind === "equipment" ? { ...map, partTypeId: "not-reviewed" } : map);
  const missing = await extendedPlan(["handle:C2", "handle:E1"], withoutType);
  expect(missing).toMatchObject({ approvalId: null, applied: false, commands: [] });
  expect(missing.candidates).toContainEqual(expect.objectContaining({ localKey: "handle:E1", reason: "native_prerequisite_missing" }));
  const wrongService = extended.map((map) => map.layer === "DUCT-CENTRE" ? { ...map, systemId: "review-water" } : map);
  expect((await extendedPlan(["handle:F2"], wrongService)).candidates).toContainEqual(expect.objectContaining({ localKey: "handle:F2", reason: "native_prerequisite_missing" }));

  const readyExtended = await extendedPlan(["handle:C2", "handle:D4", "handle:E1", "handle:F2", "handle:F3"]);
  expect(readyExtended).toMatchObject({ applied: false, approvalId: expect.stringMatching(/^approve-native:/) });
  expect((await state()).model).toEqual(after.model);
  const completed = await ok("apply-native", ...approve(readyExtended.approvalId));
  const final = (await state()).model as ModelState;
  expect(completed.applied).toBe(true);
  for (const [id, record] of Object.entries(after.model.elements)) expect(final.elements[id]).toEqual(record);
  expect(final.connections).toEqual(after.model.connections);
  expect(final.settings).toEqual(after.model.settings);
  expect(Object.keys(final.elements)).toHaveLength(Object.keys(after.model.elements).length + 5);
  const created = new Map<string, ModelState["elements"][string]>(completed.approval.created.map((x: { localKey: string; elementId: string }) => [x.localKey, final.elements[x.elementId]]));
  expect(created.get("handle:C2")).toMatchObject({ kind: "grid", label: "22", start: { x: -1100, y: 2100 }, end: { x: -1100, y: 5100 } });
  expect(created.get("handle:D4")).toMatchObject({ kind: "beam", classId: "struct.beam_steel", typeId: "review-frame", sectionName: "W12X26",
    start: { x: -600, y: 3100 }, end: { x: -600, y: 5100 }, placement: { levelId: "upper", startOffsetMm: 150, endOffsetMm: 150 } });
  expect(created.get("handle:E1")).toMatchObject({ kind: "part", typeId: "review-equipment", levelId: "upper",
    position: { x: -800, y: 6100 }, rotationDeg: 180, offsetMm: 250 });
  expect(created.get("handle:F2")).toMatchObject({ kind: "run_segment", domain: "duct", systemId: "review-supply", levelId: "upper",
    start: { x: -1600, y: 4000, z: 900 }, end: { x: -1600, y: 6100, z: 900 }, links: {}, size: { shape: "rect", width: 250, height: 150 } });
  expect(created.get("handle:F3")).toMatchObject({ kind: "run_segment", domain: "pipe", systemId: "review-water", levelId: "upper",
    start: { x: -2400, y: 4000, z: 800 }, end: { x: -2400, y: 6100, z: 800 }, links: {}, size: { shape: "pipe", nominalMm: 25.4, material: "copper" } });
  expect((await extendedPlan(["handle:F2"])).candidates).toContainEqual(expect.objectContaining({ localKey: "handle:F2", reason: "already_present" }));
  expect(await readFile(file("base.model.json"), "utf8")).toBe(original);
  expect(await readFile(file("drawing.dxf"))).toEqual(Buffer.from(bytes));
}, 120_000);
