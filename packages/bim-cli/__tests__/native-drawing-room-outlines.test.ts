/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptDrawingCoordinates, asRevision, DEFAULT_SETTINGS, drawingSiteAlignment, intakeDrawing, planCommit, siteOf,
  withUpgradePolicy, type DrawingCoordinateSetup, type ModelState,
} from "@permitzip/bim-kernel";
import { runCadCoordinationCommand } from "../src/cad-coordination";
import { modelFileText } from "../src/model-file";

const point = (x: number, y: number, z = 0) => ({ x, y, z });
const ring = (handle: string, coordinates: readonly (readonly [number, number])[], layer = "ROOM-OUTLINE") => [
  0, "LWPOLYLINE", 5, handle, 8, layer, 90, coordinates.length, 70, 1, ...coordinates.flatMap(([x, y]) => [10, x, 20, y]),
];
const box = (x: number, y: number, width: number, height: number) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]] as const;
const at = "2026-12-05T00:00:00Z";

test("places only exact approved room outlines, allows shared edges and refuses overlap, labels and stale reviews", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-dxf-room-"));
  const file = (name: string) => join(dir, name);
  const bytes = Buffer.from([0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 5, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    ...ring("A1", box(10, 20, 100, 100)), ...ring("A2", box(110, 20, 100, 100)),
    ...ring("A3", box(400, 20, 100, 100)), ...ring("A4", box(440, 40, 50, 50)),
    ...ring("A5", [[700, 20], [800, 120], [700, 120], [800, 20]]),
    ...ring("A7", box(0, 0, 240, 150), "FLOOR-PLAN"), 0, "ENDSEC", 0, "EOF", "",
  ].join("\n"));
  const source = { key: "arch/A02", revision: "01", name: "Synthetic drawing", discipline: "architecture", status: "current", format: "dxf" } as const;
  const receipt = await intakeDrawing({ source, bytes }, { async savePinnedDrawing() {} });
  const start: ModelState = { modelId: "room-study", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = withUpgradePolicy(() => true, () => planCommit(start, [], {
    baseRevision: start.revision, idempotencyKey: "test-level", actor: { id: "local", name: "Local", kind: "human" },
    command: { type: "create_level", levelId: "upper", name: "Level 3", elevationMm: 3200 },
  }, () => at));
  if (!level.ok) throw new Error(level.error.message);
  const setup: DrawingCoordinateSetup = {
    frame: { modelId: start.modelId, levelId: "upper" }, site: drawingSiteAlignment(siteOf(level.model), "Synthetic datum"),
    sourceUnit: "cm", sourceOrigin: point(10, 20), modelOriginMm: point(1000, 2000, 3200), rotationDeg: 90, tolerance: { value: 0.1, unit: "mm" },
    controlPoints: [
      { id: "A", source: point(10, 20), expectedSharedMm: { eastWest: 1000, northSouth: 2000, elevation: 3200 } },
      { id: "B", source: point(110, 20), expectedSharedMm: { eastWest: 1000, northSouth: 3000, elevation: 3200 } },
      { id: "C", source: point(10, 120), expectedSharedMm: { eastWest: 0, northSouth: 2000, elevation: 3200 } },
    ],
  };
  const coordinates = acceptDrawingCoordinates(receipt, setup, "Local reviewer");
  const modelText = modelFileText(level.model);
  const original = ["--receipt", file("receipt.json"), "--coordinates", file("coordinates.json"), "--bytes", file("draw.dxf")];
  const save = (name: string, data: unknown) => writeFile(file(name), JSON.stringify(data));
  async function run(action: string, ...args: string[]) {
    const out: string[] = [], err: string[] = [];
    const code = await runCadCoordinationCommand([action, file("review.cad.json"), ...args, "--json"], {
      async readFileIfExists(f) { return readFile(f).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? null : Promise.reject(error)); },
      async writeFile(f, content) { await writeFile(f, content); },
      stdout: (data) => out.push(data), stderr: (data) => err.push(data), now: () => at,
    });
    return { code, err: err.join(" "), report: out[0] ? JSON.parse(out[0]) : null };
  }
  async function ok(action: string, ...args: string[]) {
    const result = await run(action, ...args);
    if (result.code !== 0) throw new Error(result.err);
    return result.report;
  }
  const apply = (id: string) => run("apply-native", "--accept", id, "--by", "Local reviewer", "--note", "Just the intended room outlines");
  const labels = [
    { localKey: "handle:A1", number: "301", name: "Assembly" },
    { localKey: "handle:A2", number: "302", name: "Storage" },
    { localKey: "handle:A3", number: "303", name: "Unchecked" },
    { localKey: "handle:A4", number: "304", name: "Nested" },
  ];
  const mapping = (select: readonly string[], roomLabels = labels) => ({ layers: [{ layer: "ROOM-OUTLINE", kind: "room" }], select, roomLabels });
  async function proposal(select: readonly string[], roomLabels = labels) {
    await save("mapping.json", mapping(select, roomLabels));
    return ok("propose-native", "--mapping", file("mapping.json"), ...original);
  }
  const state = async () => JSON.parse(await readFile(file("review.cad.json"), "utf8"));
  try {
    await Promise.all([writeFile(file("draw.dxf"), bytes), writeFile(file("original.model.json"), modelText), save("receipt.json", receipt), save("coordinates.json", coordinates)]);
    await ok("init", "--model", file("original.model.json"), ...original, "--underlay", "reviewed-background");
    const base = (await state()).model as ModelState;
    const noLabel = await proposal(["handle:A1"], []);
    expect(noLabel).toMatchObject({ approvalId: null, candidates: expect.arrayContaining([expect.objectContaining({ localKey: "handle:A1", reason: "room_label_missing" })]) });
    const duplicate = await proposal(["handle:A1"], labels.map((label, i) => i === 1 ? { ...label, number: "301" } : label));
    expect(duplicate).toMatchObject({ approvalId: null, candidates: expect.arrayContaining([expect.objectContaining({ localKey: "handle:A1", reason: "room_number_repeated" })]) });
    const refused = await proposal(["handle:A1", "handle:A3", "handle:A4", "handle:A5"]);
    expect(refused).toMatchObject({ approvalId: null, commands: [], candidates: expect.arrayContaining([
      expect.objectContaining({ localKey: "handle:A3", reason: "room_overlap", detail: expect.stringContaining("handle:A4") }),
      expect.objectContaining({ localKey: "handle:A4", reason: "room_overlap" }),
      expect.objectContaining({ localKey: "handle:A5", reason: "invalid_outline" }),
    ]) });
    const ready = await proposal(["handle:A1", "handle:A2"]);
    expect(ready.approvalId).toMatch(/^approve-native:/);
    expect(ready.commands).toHaveLength(2);
    expect(ready.warnings).toEqual(expect.arrayContaining([expect.stringContaining("do not establish wall coverage")]));
    expect((await state()).model).toEqual(base);
    await save("mapping.json", mapping(["handle:A1", "handle:A2"], labels.map((label, i) => i === 0 ? { ...label, name: "Changed after review" } : label)));
    expect(await apply(ready.approvalId)).toMatchObject({ code: 1, err: expect.stringContaining("inputs changed") });
    expect((await state()).model).toEqual(base);
    expect((await proposal(["handle:A2", "handle:A1"])).approvalId).toBe(ready.approvalId);
    const applied = await apply(ready.approvalId);
    expect(applied).toMatchObject({ code: 0, report: { applied: true, approval: { created: [
      { localKey: "handle:A1", featureId: receipt.id + ":handle:A1" },
      { localKey: "handle:A2", featureId: receipt.id + ":handle:A2" },
    ] } } });
    const after = (await state()).model as ModelState;
    const rooms = Object.values(after.elements).filter((row) => row.kind === "room").sort((a, b) => a.number.localeCompare(b.number));
    expect(rooms).toMatchObject([
      { number: "301", name: "Assembly", areaSqM: 1, outline: [{ x: 1000, y: 2000 }, { x: 1000, y: 3000 }, { x: 0, y: 3000 }, { x: 0, y: 2000 }] },
      { number: "302", name: "Storage", areaSqM: 1, partition: { level: "Level 3" } },
    ]);
    for (const [id, row] of Object.entries(base.elements)) expect(after.elements[id]).toEqual(row);
    expect(await readFile(file("original.model.json"), "utf8")).toBe(modelText);
    expect(await readFile(file("draw.dxf"))).toEqual(bytes);
    expect((await proposal(["handle:A1"])).approvalId).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
