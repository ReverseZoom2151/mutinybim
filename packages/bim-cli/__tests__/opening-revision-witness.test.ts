/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ACadVersion, CadDocument, DxfWriter, Line, UnitsType, XYZ } from "@node-projects/acad-ts";
import { inspectCadOpeningMarker, parseCadFile } from "@permitzip/bim-cad";
import { asRevision, DEFAULT_SETTINGS, payloadDigest, type ModelState } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const repoRoot = path.resolve(__dirname, "../../..");
const empty: ModelState = { modelId: "explicit-opening-witness", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const encode = (raw: string) => new TextEncoder().encode(raw);
const pin = (bytes: Uint8Array) => "sha384:" + createHash("sha384").update(bytes).digest("hex");

function dxf(markerShift: number, extraShift: number) {
  const d = new CadDocument(ACadVersion.AC1018);
  d.header!.insUnits = UnitsType.Millimeters;
  const marker = new Line(), distractor = new Line();
  marker.startPoint = new XYZ(1250 + markerShift, 0, 0);
  marker.endPoint = new XYZ(2150 + markerShift, 0, 0);
  distractor.startPoint = new XYZ(1275 + extraShift, 70, 0);
  distractor.endPoint = new XYZ(2160 + extraShift, 70, 0);
  d.modelSpace?.entities.add(marker);
  d.modelSpace?.entities.add(distractor);
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, d, false);
  return { bytes: encode(chunks.join("")), handle: marker.handle.toString(16).toUpperCase(), distractor: distractor.handle.toString(16).toUpperCase() };
}

function script(body: string) {
  return [
    'import { building, defineScript, documents, units } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: { levels: true, kinds: ["opening", "wall", "determination", "drawing_underlay"] }, parameters: {}, run(ctx) {',
    body, "} });",
  ].join("\n");
}

async function apply(model: ModelState, body: string) {
  const result = await runScriptThroughCoreTools(model, script(body), { apply: true, repoRoot });
  expect(result.ok ? "saved" : JSON.stringify({ checked: result.checked, preview: result.preview })).toBe("saved");
  return result.model;
}

function underlay(id: string, bytes: Uint8Array) {
  const data = {
    type: "place_underlay", underlayId: id, levelId: "L1", vectors: parseCadFile(bytes).vectors,
    source: { format: "dxf", name: id + ".dxf", ref: "never-open-" + id + ".dxf", provider: "local.cad", sourceFileDigest: payloadDigest(bytes) },
    calibration: { method: "cad_units", unit: "mm" },
  };
  return "ctx.edit(" + JSON.stringify(data) + ");";
}

const pair = (reviewId: string, openingId: string, markerHandle: string, retained: Uint8Array, current: Uint8Array) =>
  encode(JSON.stringify({
    format: "mutiny-dxf-opening-revision/v1", modelId: empty.modelId, openingId, reviewId, seriesId: "ISSUED-ARH",
    markerHandle, retainedUnderlayId: "underlay-prior", currentUnderlayId: "underlay-next", retainedDigest: pin(retained), currentDigest: pin(current),
  }));

const review = (reviewId: string, openingId: string, manifest: Uint8Array) => "documents.recordOpeningReview(ctx, " + JSON.stringify({
  id: reviewId, openingId, disposition: "accepted", owner: "Synthetic architecture", decidedBy: "Sample reviewer",
  reason: "Explicitly confirmed the same tagged opening line in these two reviewed originals.",
  drawingId: "underlay-prior", sourcePairDigest: pin(manifest),
}) + ");";

async function reopen(retained: ModelState, current: ModelState, dxfs: readonly [Uint8Array, Uint8Array], manifest: Uint8Array) {
  const dir = mkdtempSync(path.join(tmpdir(), "mutiny-dxf-opening-witness-"));
  const names = ["retained.model.json", "current.model.json", "retained.dxf", "current.dxf", "pair.json"].map((item) => path.join(dir, item));
  const content = [encode(modelFileText(retained)), encode(modelFileText(current)), ...dxfs, manifest];
  const made: string[] = [];
  try {
    names.forEach((name, i) => { writeFileSync(name, content[i]!, { flag: "wx" }); made.push(name); });
    const [old, next, oldDxf, newDxf, pairFile] = names as [string, string, string, string, string];
    const reads: string[] = [];
    let stdout = "", stderr = "";
    const status = await runMutiny([
      "review", "opening-revision", old, next, "--retained-dxf", oldDxf, "--current-dxf", newDxf, "--pair", pairFile, "--json",
    ], {
      readFile: async () => { throw new Error("Unplanned file read"); },
      readFileIfExists: async (name) => {
        if (!names.includes(name)) throw new Error("Unexpected read of a document-provided path");
        reads.push(name);
        return readFileSync(name);
      },
      writeFile: async () => { throw new Error("Unexpected write"); },
      stdout: (out) => { stdout += out; }, stderr: (out) => { stderr += out; }, repoRoot,
    });
    expect(reads).toEqual(names);
    names.forEach((name, i) => expect(readFileSync(name)).toEqual(Buffer.from(content[i]!)));
    return { status, report: stdout ? JSON.parse(stdout) : undefined, stderr };
  } finally {
    for (const name of made) unlinkSync(name);
    rmdirSync(dir);
  }
}

it("reopens explicit DXF identity and the three genuine native quantity rows without inferring contact dependencies", async () => {
  const before = dxf(0, 0), moved = dxf(200, 30), onlyDistractorMoved = dxf(0, 50);
  expect(before.handle).toBe(moved.handle);
  expect(before.handle).toBe(onlyDistractorMoved.handle);
  expect(before.handle).not.toBe(before.distractor);
  expect(inspectCadOpeningMarker(before.bytes, before.handle)).toMatchObject({ state: "found", unit: "mm" });
  const base = await apply(empty, [
    'ctx.edit({ type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 });',
    'ctx.edit({ type: "create_element", kind: "wall", elementId: "wall-host", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 150, heightMm: 2600 } });',
    'ctx.edit({ type: "create_element", kind: "wall", elementId: "wall-near", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 70 }, end: { x: 4000, y: 70 } }, size: { thicknessMm: 150, heightMm: 2600 } });',
    'ctx.edit({ type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [], openings: [{ openingId: "open-target", wallId: "wall-host", offsetMm: 1700, widthMm: 900, heightMm: 2000, kind: "door", mark: "D-101" }, { openingId: "open-near", wallId: "wall-near", offsetMm: 1700, widthMm: 900, heightMm: 2000, kind: "door", mark: "D-near" }] });',
    underlay("underlay-prior", before.bytes),
  ].join("\n"));

  const pairA = pair("approved", "open-target", before.handle, before.bytes, moved.bytes);
  const retained = await apply(base, review("approved", "open-target", pairA));
  const current = await apply(retained, underlay("underlay-next", moved.bytes));
  const changed = await reopen(retained, current, [before.bytes, moved.bytes], pairA);
  expect(changed).toMatchObject({ status: 0, report: {
    status: "marker_changed", openingId: "open-target", sourcePairDigest: pin(pairA), modelChanged: false, quantityValuesChanged: false,
    oldMarker: [{ x: 1250, y: 0, z: 0 }, { x: 2150, y: 0, z: 0 }],
    newMarker: [{ x: 1450, y: 0, z: 0 }, { x: 2350, y: 0, z: 0 }],
    quantityRows: [
      { elementId: "open-target", measure: "qto.area", value: 1.8, unit: "m2" },
      { elementId: "wall-host", measure: "qto.area_net", unit: "m2" },
      { elementId: "wall-host", measure: "qto.volume", unit: "m3" },
    ],
  } });
  expect(changed.report.quantityRows[1].value).toBeCloseTo(8.6, 8);
  expect(changed.report.quantityRows[2].value).toBeCloseTo(1.29, 8);

  const changedNative = await apply(current, 'building.moveOpening(ctx, "open-target", { x: units.mm(100), y: units.mm(0) });');
  expect(await reopen(retained, changedNative, [before.bytes, moved.bytes], pairA))
    .toMatchObject({ status: 1, report: { status: "unverified", reason: "review_scope_changed", quantityRows: [] } });
  const anotherCut = await apply(current, 'ctx.edit({ type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [], openings: [{ openingId: "sibling", wallId: "wall-host", offsetMm: 3100, widthMm: 600, heightMm: 1800, kind: "door" }] });');
  expect(await reopen(retained, anotherCut, [before.bytes, moved.bytes], pairA))
    .toMatchObject({ status: 1, report: { reason: "native_quantity_scope_changed", quantityRows: [] } });
  const duplicateField = encode(new TextDecoder().decode(pairA).replace('{"format":', '{"markerHandle":"1","format":'));
  const manifestError = await reopen(retained, current, [before.bytes, moved.bytes], duplicateField);
  expect(manifestError.status).toBe(1);
  expect(manifestError.stderr).toContain("one exact marker handle");
  const wrongPair = pair("approved", "open-target", before.distractor, before.bytes, moved.bytes);
  expect(await reopen(retained, current, [before.bytes, moved.bytes], wrongPair))
    .toMatchObject({ status: 1, report: { reason: "no_exact_accepted_source_pair", quantityRows: [] } });
  expect(await reopen(retained, current, [before.bytes, onlyDistractorMoved.bytes], pairA))
    .toMatchObject({ status: 1, report: { reason: "original_drawing_bytes_or_placement_unverified", quantityRows: [] } });

  const pairNear = pair("wrong-opening", "open-near", before.handle, before.bytes, moved.bytes);
  const wrong = await apply(base, review("wrong-opening", "open-near", pairNear));
  expect(await reopen(wrong, await apply(wrong, underlay("underlay-next", moved.bytes)), [before.bytes, moved.bytes], pairNear))
    .toMatchObject({ status: 1, report: { reason: "retained_marker_does_not_match_exact_accepted_opening", quantityRows: [] } });

  const pairStill = pair("stationary", "open-target", before.handle, before.bytes, onlyDistractorMoved.bytes);
  const stationary = await apply(base, review("stationary", "open-target", pairStill));
  expect(await reopen(stationary, await apply(stationary, underlay("underlay-next", onlyDistractorMoved.bytes)), [before.bytes, onlyDistractorMoved.bytes], pairStill))
    .toMatchObject({ status: 0, report: { status: "same_marker" } });

  // One explicit handle appearing twice in the newer original is a real ambiguity, even if a parser would keep only one.
  const text = new TextDecoder().decode(moved.bytes);
  const lines = text.split(/\r?\n/u);
  const duplicateAt = lines.findIndex((value, i) => i % 2 === 1 && lines[i - 1]?.trim() === "5" && value.trim() === moved.distractor);
  expect(duplicateAt).toBeGreaterThan(0);
  lines[duplicateAt] = before.handle;
  const ambiguous = encode(lines.join("\n"));
  expect(inspectCadOpeningMarker(ambiguous, before.handle)).toEqual({ state: "ambiguous" });
  const pairAmbiguous = pair("ambiguous", "open-target", before.handle, before.bytes, ambiguous);
  const ambiguousReview = await apply(base, review("ambiguous", "open-target", pairAmbiguous));
  // Save the new raw source pin using the original vector cache, since outlines do not attest handle identity.
  const selectedDxf = JSON.stringify({ type: "place_underlay", underlayId: "underlay-next", levelId: "L1",
    source: { format: "dxf", name: "Duplicate handle", ref: "never-open.dxf", provider: "local.cad", sourceFileDigest: payloadDigest(ambiguous) },
    vectors: parseCadFile(moved.bytes).vectors, calibration: { method: "cad_units", unit: "mm" } });
  expect(await reopen(ambiguousReview, await apply(ambiguousReview, "ctx.edit(" + selectedDxf + ");"), [before.bytes, ambiguous], pairAmbiguous))
    .toMatchObject({ status: 1, report: { reason: "ambiguous_marker_handle", quantityRows: [] } });
}, 90_000);
