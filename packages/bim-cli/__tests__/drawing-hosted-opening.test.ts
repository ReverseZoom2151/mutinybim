/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ACadVersion, CadDocument, Circle, DwgWriter, DxfWriter, Layer, Line, UnitsType, XYZ } from "@node-projects/acad-ts";
import { parseCadFile } from "@permitzip/bim-cad";
import { asRevision, DEFAULT_SETTINGS, hostVoidsOf, payloadDigest, voidAreaM2, type ModelState } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const repoRoot = path.resolve(__dirname, "../../..");
const empty: ModelState = { modelId: "reviewed-cad-void", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const encode = (raw: string) => new TextEncoder().encode(raw);
const json = (value: unknown) => encode(JSON.stringify(value));

function original(format: "dxf" | "dwg" = "dxf", markerY = 0, changeLinked = 0) {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.header!.insUnits = UnitsType.Centimeters;
  const openingLayer = new Layer("A-OPENING"), linkedLayer = new Layer("A-REF-ONLY");
  doc.layers?.add(openingLayer); doc.layers?.add(linkedLayer);
  function line(layer: Layer, start: number, end: number, y: number) {
    const item = new Line();
    item.layer = layer;
    item.startPoint = new XYZ(start, y, 0); item.endPoint = new XYZ(end, y, 0);
    doc.modelSpace?.entities.add(item);
    return item.handle.toString(16).toUpperCase();
  }
  const marker = line(openingLayer, 125, 215, markerY), unselected = line(linkedLayer, 260 + changeLinked, 320, 0);
  const circle = new Circle();
  circle.layer = openingLayer; circle.radius = 15; circle.center = new XYZ(80, 0, 0);
  doc.modelSpace?.entities.add(circle);
  const unsupported = circle.handle.toString(16).toUpperCase();
  if (format === "dwg") return { bytes: Buffer.from(DwgWriter.writeToBuffer(doc)), marker, unselected, unsupported };
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
  return { bytes: encode(chunks.join("")), marker, unselected, unsupported };
}

async function setup(format: "dxf" | "dwg", data: Uint8Array, options: { offset?: boolean; overlap?: boolean; locked?: boolean } = {}) {
  const wall = (id: string, levelId: string, x: number) => ({ type: "create_element", kind: "wall", elementId: id, levelId,
    placement: { kind: "line", start: { x, y: 220 }, end: { x, y: 4220 } }, size: { thicknessMm: 150, heightMm: 2650 } });
  const commands = [{ type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3200 },
    wall("wall-host", "L2", 120), wall("wall-near", "L2", 190), wall("wall-level-below", "L1", 120),
    { type: "place_underlay", underlayId: "retained", levelId: "L2", vectors: parseCadFile(data).vectors,
      source: { format, sourceFileDigest: payloadDigest(data), provider: "local.cad", ref: "not-an-input.dxf", name: "Archive" },
      placement: { kind: "level", levelId: "L2", ...(options.offset ? { elevationOffsetMm: 50 } : {}) },
      calibration: { method: "cad_units", unit: "cm" }, modelAt: { x: 120, y: 220 }, rotationDeg: 90 },
    { type: "create_hosted", elementId: "unrelated-void", kind: "opening", openingType: "opening", hostId: "wall-near", s: 3100,
      side: 1, size: { widthMm: 300, heightMm: 500 } },
    ...(options.overlap ? [{ type: "create_hosted", elementId: "existing-void", kind: "opening", openingType: "opening", hostId: "wall-host", s: 1700,
      side: 1, size: { widthMm: 600, heightMm: 500 } }] : []),
  ];
  const source = `import { building, defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["drawing_underlay", "opening", "wall"], levels: true }, parameters: {}, run(ctx) {
  ${commands.map((command) => `ctx.edit(${JSON.stringify(command)});`).join("\n")}
  ${options.locked ? 'building.lock(ctx, "wall-host", "Retained existing wall");' : ""}
} });`;
  const applied = await runScriptThroughCoreTools(empty, source, { apply: true, repoRoot });
  if (!applied.ok) throw new Error(JSON.stringify({ checked: applied.checked, preview: applied.preview, applied: applied.applied }));
  return applied.model;
}

const manifest = (markerHandle: string) => ({ format: "mutiny-native-dxf-hosted-opening/v1", underlayId: "retained", wallId: "wall-host", levelId: "L2",
  openingId: "one-reviewed-void", markerHandle, heightMm: 1100, sillMm: 300,
  layerMap: [{ layer: "A-OPENING", treatment: "opening" }, { layer: "A-REF-ONLY", treatment: "linked_only" }] });

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "mutiny-native-hosted-opening-"));
  const made = new Set<string>();
  const file = (name: string) => path.join(dir, name);
  function write(name: string, bytes: Uint8Array) { writeFileSync(file(name), bytes, { flag: "wx" }); made.add(file(name)); }
  function cleanup() { for (const name of made) unlinkSync(name); rmdirSync(dir); }
  async function run(model: string, drawing: string, selector: string, extra?: readonly string[]) {
    const reads: string[] = [], writes: string[] = [];
    const selected = [model, drawing, selector].map(file);
    const args = ["review", "hosted-opening", selected[0]!, "--drawing", selected[1]!, "--selection", selected[2]!, "--json", ...(extra ?? [])];
    let stdout = "", stderr = "";
    const status = await runMutiny(args, {
      repoRoot,
      readFile: async () => { throw new Error("Unplanned read"); },
      readFileIfExists: async (name) => {
        if (!selected.includes(name)) throw new Error("Unplanned read from a stored drawing path");
        reads.push(name);
        return readFileSync(name);
      },
      writeFile: async () => { throw new Error("The inputs must never be replaced"); },
      writeNewFile: async (name, bytes) => {
        expect(name).toBe(file("approved.model.json"));
        writes.push(name);
        if (made.has(name)) return false;
        write("approved.model.json", bytes);
        return true;
      },
      stdout: (out) => { stdout += out; }, stderr: (out) => { stderr += out; },
    });
    expect(reads).toEqual(selected);
    return { status, report: stdout ? JSON.parse(stdout) : undefined, stderr, writes, args };
  }
  return { file, made, write, cleanup, run };
}

it("creates only the explicitly reviewed opening on the saved rotated centimetre datum and leaves its drawing and other records unchanged", async () => {
  const draw = original(), changed = original("dxf", 0, 20);
  const before = await setup("dxf", draw.bytes), baseBytes = encode(modelFileText(before));
  const f = fixture();
  try {
    f.write("model.model.json", baseBytes); f.write("retained.dxf", draw.bytes); f.write("unapproved.dxf", changed.bytes);
    f.write("select.json", json(manifest(draw.marker)));
    f.write("other-select.json", json({ ...manifest(draw.marker), heightMm: 1150 }));
    f.write("newer.model.json", encode(modelFileText({ ...before, revision: asRevision(before.revision + 1) })));
    const preview = await f.run("model.model.json", "retained.dxf", "select.json");
    if (preview.status !== 0) throw new Error(JSON.stringify(preview.report ?? preview.stderr));
    expect(preview).toMatchObject({ status: 0, writes: [], report: { status: "previewed", modelChanged: false, wallId: "wall-host", levelId: "L2",
      datumElevationMm: 3200, sourceUnit: "cm", originalDigest: payloadDigest(draw.bytes), markerLayer: "A-OPENING", changes: { creates: 1, edits: 0, deletes: 0 },
      opening: { type: "unfilled_wall_opening", widthMm: 900, offsetMm: 1700, sillMm: 300, heightMm: 1100, centre: { x: 120, y: 1920 } },
    } });
    expect((await f.run("model.model.json", "retained.dxf", "select.json")).report.planDigest).toBe(preview.report.planDigest);
    const approval = ["--approve", preview.report.planDigest, "--out", f.file("approved.model.json")];
    for (const [model, dxf, selector, reason] of [
      ["newer.model.json", "retained.dxf", "select.json", "approval_does_not_match_exact_plan"],
      ["model.model.json", "retained.dxf", "other-select.json", "approval_does_not_match_exact_plan"],
      ["model.model.json", "unapproved.dxf", "select.json", "original_drawing_bytes_do_not_match"],
    ] as const) expect(await f.run(model, dxf, selector, approval)).toMatchObject({ status: 1, writes: [], report: { status: "left_linked", reason } });
    const applied = await f.run("model.model.json", "retained.dxf", "select.json", approval);
    expect(applied).toMatchObject({ status: 0, writes: [f.file("approved.model.json")], report: { status: "saved_new_model", inputModelChanged: false } });
    const after: ModelState = JSON.parse(readFileSync(f.file("approved.model.json"), "utf8"));
    const id = "one-reviewed-void";
    expect(after.elements[id]).toMatchObject({ kind: "opening", openingType: "opening", hostId: "wall-host", width: 900, height: 1100, offset: 1700 });
    expect(Object.fromEntries(Object.entries(after.elements).filter(([key]) => key !== id))).toEqual(before.elements);
    expect(hostVoidsOf(after.elements, "wall-near")).toEqual(hostVoidsOf(before.elements, "wall-near"));
    expect(hostVoidsOf(before.elements, "wall-host")).toEqual([]);
    const [opening] = hostVoidsOf(after.elements, "wall-host");
    expect(opening).toMatchObject({ elementId: id, role: "open", profile: [{ x: 1250, y: 300 }, { x: 2150, y: 300 }, { x: 2150, y: 1400 }, { x: 1250, y: 1400 }] });
    expect(voidAreaM2(opening!)).toBeCloseTo(0.99);
    expect(readFileSync(f.file("model.model.json"))).toEqual(Buffer.from(baseBytes));
    expect(readFileSync(f.file("retained.dxf"))).toEqual(Buffer.from(draw.bytes));
    expect(await f.run("model.model.json", "retained.dxf", "select.json", approval))
      .toMatchObject({ status: 1, report: { status: "left_linked", reason: "destination_exists_no_file_replaced" } });
    const actualBin = spawnSync(process.execPath, [path.join(repoRoot, "packages/bim-cli/bin/mutiny.mjs"), ...preview.args, "--approve", preview.report.planDigest,
      "--out", f.file("windows-cli.model.json")], { cwd: repoRoot, encoding: "utf8", timeout: 35000 });
    if (actualBin.status !== 0 || actualBin.error) throw new Error(actualBin.stderr || String(actualBin.error));
    f.made.add(f.file("windows-cli.model.json"));
    expect(JSON.parse(actualBin.stdout)).toMatchObject({ planDigest: preview.report.planDigest, status: "saved_new_model" });
    expect(JSON.parse(readFileSync(f.file("windows-cli.model.json"), "utf8"))).toEqual(after);
  } finally { f.cleanup(); }
}, 120000);

it("leaves conflicting layer choices, unsupported source entities, a nearby wall or unsupported datum linked", async () => {
  const dxf = original(), dwg = original("dwg"), shifted = original("dxf", 2);
  const before = await setup("dxf", dxf.bytes);
  const f = fixture();
  try {
    f.write("default.model.json", encode(modelFileText(before))); f.write("retained.dxf", dxf.bytes);
    f.write("dwg.model.json", encode(modelFileText(await setup("dwg", dwg.bytes)))); f.write("retained.dwg", dwg.bytes);
    f.write("shifted.model.json", encode(modelFileText(await setup("dxf", shifted.bytes)))); f.write("shifted.dxf", shifted.bytes);
    f.write("offset.model.json", encode(modelFileText(await setup("dxf", dxf.bytes, { offset: true }))));
    f.write("overlap.model.json", encode(modelFileText(await setup("dxf", dxf.bytes, { overlap: true }))));
    f.write("locked.model.json", encode(modelFileText(await setup("dxf", dxf.bytes, { locked: true }))));
    const cases = [
      ["default", "retained.dxf", { ...manifest(dxf.marker), layerMap: [...manifest(dxf.marker).layerMap, { layer: "a-opening", treatment: "linked_only" }] }, "conflicting_layer_interpretations"],
      ["default", "retained.dxf", manifest(dxf.unselected), "marker_layer_was_not_selected_for_an_opening"],
      ["default", "retained.dxf", manifest(dxf.unsupported), "unsupported_or_missing_marker"],
      ["default", "retained.dxf", { ...manifest(dxf.marker), wallId: "wall-near" }, "marker_is_not_on_selected_wall_at_datum"],
      ["default", "retained.dxf", { ...manifest(dxf.marker), wallId: "wall-level-below" }, "unsupported_wall_host_or_datum"],
      ["shifted", "shifted.dxf", manifest(shifted.marker), "marker_is_not_on_selected_wall_at_datum"],
      ["offset", "retained.dxf", manifest(dxf.marker), "unverified_level_datum"],
      ["overlap", "retained.dxf", manifest(dxf.marker), "native_opening_refused"],
      ["locked", "retained.dxf", manifest(dxf.marker), "wall_host_is_locked"],
      ["dwg", "retained.dwg", manifest(dwg.marker), "unsupported_source_format"],
    ] as const;
    for (const [i, [model, dxf, input, reason]] of cases.entries()) {
      const request = `selection-${i}.json`;
      f.write(request, json(input));
      const result = await f.run(model + ".model.json", dxf, request);
      expect(result).toMatchObject({ status: 1, writes: [], report: { status: "left_linked", modelChanged: false, reason } });
      expect(result.report.planDigest).toBeUndefined();
    }
  } finally { f.cleanup(); }
}, 120000);
