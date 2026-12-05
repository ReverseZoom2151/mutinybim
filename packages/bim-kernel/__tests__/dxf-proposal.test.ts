import { acceptDrawingCoordinates, type DrawingCoordinateSetup } from "../src/coordination/coordinate-setup";
import { intakeDrawing, type DrawingSourceInput } from "../src/coordination/drawing-intake";
import { dxfProposalPreviewSvg, previewDxfProposal, reviewDxfProposalAdoption, type DxfProposalDraft } from "../src/coordination/dxf-proposal";

const p = (x: number, y: number, z = 0) => ({ x, y, z });
const source: DrawingSourceInput = { key: "sample-reference-A100", revision: "01", name: "Layout reference", format: "dxf", discipline: "architecture", status: "current" };
const setup: DrawingCoordinateSetup = {
  frame: { modelId: "sample-coordination", levelId: "floor" }, sourceUnit: "ft", sourceOrigin: p(10, -5, 1), modelOriginMm: p(1000, 2000, 300), rotationDeg: 90,
  site: { basePoint: p(0, 0), basePointShared: { eastWest: 0, northSouth: 0, elevation: 0 }, trueNorthDeg: 0, verticalDatum: "Test datum" },
  tolerance: { value: 0.1, unit: "mm" },
  controlPoints: [
    { id: "A", source: p(10, -5, 1), expectedSharedMm: { eastWest: 1000, northSouth: 2000, elevation: 300 } },
    { id: "B", source: p(11, -5, 1), expectedSharedMm: { eastWest: 1000, northSouth: 2304.8, elevation: 300 } },
    { id: "C", source: p(10, -4, 1), expectedSharedMm: { eastWest: 695.2, northSouth: 2000, elevation: 300 } },
  ],
};
const utf8 = new TextEncoder();
const line = (id: string, layer: string, x: number, y: number, yEnd = y + 1) => [0, "LINE", 5, id, 8, layer, 10, x, 20, y, 30, 2, 11, x, 21, yEnd, 31, 2];
const drawing = (...entities: (string | number)[][]) => [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 2, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", ...entities.flat(), 0, "ENDSEC", 0, "EOF", ""].join("\n");
async function pin(revision: string, bytes: string, coordinates = setup) {
  const receipt = await intakeDrawing({ source: { ...source, revision }, bytes: utf8.encode(bytes) }, { async savePinnedDrawing() {} });
  return { receipt, coordinates: acceptDrawingCoordinates(receipt, coordinates, "Sample reviewer") };
}
function proposal(id: string, x: number, targetLayer = "AUTHOR") {
  const start = 2304.8 + (x - 11) * 304.8;
  return { id, targetLayer, startMm: p(1000, start, 604.8), endMm: p(695.2, start, 604.8) };
}

test("writes a separate coordinate-true DXF layer and preserves the exact approved selection", async () => {
  const original = drawing(line("A0", "BASE", 10, -5));
  const base = await pin("01", original);
  const input = { toleranceMm: 0.5, lines: [proposal("add-one", 11)] };
  const preview = previewDxfProposal(base, input);
  const overlay = await pin("overlay", preview.dxf);
  expect(preview.receipt).toMatchObject({ sourceUnit: "ft", source: { revision: "01", sha256: base.receipt.source.digest }, controlPoints: setup.controlPoints });
  expect(overlay.receipt.source.digest).toBe(preview.receipt.dxfSha256);
  expect(overlay.receipt.features).toEqual([expect.objectContaining({ layer: "MUTINY-PROPOSED", points: [p(11, -5, 2), p(11, -4, 2)] })]);
  expect(dxfProposalPreviewSvg(preview.receipt)).toContain('x1="11" y1="5"');
  expect(previewDxfProposal(base, input).receipt.approvalId).toBe(preview.receipt.approvalId);
  expect(previewDxfProposal(base, { ...input, lines: [proposal("add-one", 12)] }).receipt.approvalId).not.toBe(preview.receipt.approvalId);
  expect(base.receipt.features).toEqual([expect.objectContaining({ layer: "BASE", points: [p(10, -5, 2), p(10, -4, 2)] })]);
  expect(() => previewDxfProposal(base, { ...input, lines: [proposal("x", 11, "MUTINY-PROPOSED")] })).toThrow("author's target layer");
});

test("separates newly matched segments from prior geometry, duplicates, and untouched overlay layers", async () => {
  const base = await pin("01", drawing(line("A0", "AUTHOR", 12, -5)));
  const returned = await pin("02", drawing(
    line("B0", "author", 11, -4, -5), line("B1", "AUTHOR", 12, -5),
    line("B2", "MUTINY-PROPOSED", 13, -5), line("B3", "AUTHOR", 14, -5), line("B4", "AUTHOR", 14, -5),
    line("B5", "UNRELATED", 15, -5), line("B6", "AUTHOR", 16, -5),
  ));
  const draft: DxfProposalDraft = { toleranceMm: 0.5, lines: [proposal("new", 11), proposal("old", 12), proposal("overlay", 13),
    proposal("duplicate", 14), proposal("wrong-layer", 15), proposal("shared-a", 16), proposal("shared-b", 16)] };
  const result = reviewDxfProposalAdoption(base, returned, draft, previewDxfProposal(base, draft).receipt.approvalId);
  expect(result.applied).toBe(false);
  expect(Object.fromEntries(result.rows.map((r) => [r.id, r.status]))).toEqual({ new: "matched-in-return", old: "already-present", overlay: "proposal-layer-only", duplicate: "ambiguous", "wrong-layer": "not-observed", "shared-a": "ambiguous", "shared-b": "ambiguous" });
  expect(result.rows.find((row) => row.id === "new")?.returned).toHaveLength(1);
  expect(() => reviewDxfProposalAdoption(base, returned, draft, "wrong")).toThrow("selected proposals changed");
  expect(() => reviewDxfProposalAdoption(base, base, draft, previewDxfProposal(base, draft).receipt.approvalId)).toThrow("newly issued");
});

test("does not compare accepted coordinate bases from different levels or use spoofed source approval", async () => {
  const base = await pin("01", drawing(line("A0", "BASE", 10, -5)));
  const returned = await pin("02", drawing(line("B0", "AUTHOR", 11, -5)), { ...setup, frame: { ...setup.frame, levelId: "another" } });
  const draft = { toleranceMm: 0.5, lines: [proposal("new", 11)] };
  const approval = previewDxfProposal(base, draft).receipt.approvalId;
  expect(() => reviewDxfProposalAdoption(base, returned, draft, approval)).toThrow("same reviewed model, level and site");
  expect(() => previewDxfProposal({ ...base, coordinates: { ...base.coordinates, setup: { ...setup, rotationDeg: 180 } } }, draft)).toThrow();
});

test("refuses precision loss after reapplying a displaced drawing's actual DXF coordinates", async () => {
  const shift = 1e11;
  const offset = (raw: ReturnType<typeof p>) => ({ ...raw, x: raw.x + shift });
  const displaced = { ...setup, sourceOrigin: offset(setup.sourceOrigin),
    controlPoints: setup.controlPoints.map((cp) => ({ ...cp, source: offset(cp.source) })) };
  const base = await pin("01", drawing(line("A0", "BASE", shift + 10, -5)), displaced);
  const reference = proposal("precise-new", 11);
  const precise = { ...reference, startMm: { ...reference.startMm, y: reference.startMm.y + 0.0015 },
    endMm: { ...reference.endMm, y: reference.endMm.y + 0.0015 } };
  expect(() => previewDxfProposal(base, { toleranceMm: 0.001, lines: [precise] })).toThrow("cannot represent a requested endpoint");
  expect(previewDxfProposal(base, { toleranceMm: 0.1, lines: [precise] }).receipt.sourceLines).toHaveLength(1);
});
