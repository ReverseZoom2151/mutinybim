/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import {
  acceptDrawingCoordinates, asRevision, DEFAULT_SETTINGS, intakeDrawing, type DrawingCoordinateSetup, type DrawingSourceInput,
} from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "../src/examples";

it("reports an overlay and witnessed matches through the core kit without an apply step or file side effect", async () => {
  const modelId = "dxf-overlay-proof", point = (x: number, y: number) => ({ x, y, z: 0 });
  const original: DrawingSourceInput = {
    key: "structure/S-101", revision: "01", name: "Synthetic drawing", discipline: "structure", format: "dxf", status: "current",
  };
  const setup: DrawingCoordinateSetup = {
    frame: { modelId, levelId: "L1" }, sourceUnit: "mm", sourceOrigin: point(0, 0), modelOriginMm: point(0, 0),
    rotationDeg: 0, tolerance: { value: 0.1, unit: "mm" },
    site: { basePoint: point(0, 0), basePointShared: { eastWest: 0, northSouth: 0, elevation: 0 }, trueNorthDeg: 0, verticalDatum: "Sample datum" },
    controlPoints: [
      { id: "A", source: point(0, 0), expectedSharedMm: { eastWest: 0, northSouth: 0, elevation: 0 } },
      { id: "B", source: point(1000, 0), expectedSharedMm: { eastWest: 1000, northSouth: 0, elevation: 0 } },
    ],
  };
  async function pin(revision: string, offset: number) {
    const text = [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
      0, "LINE", 8, "S-WALL", 10, 0, 20, offset, 11, 1000, 21, offset, 0, "ENDSEC", 0, "EOF", ""].join("\n");
    const receipt = await intakeDrawing({ source: { ...original, revision }, bytes: new TextEncoder().encode(text) },
      { async savePinnedDrawing() {} });
    return { receipt, coordinates: acceptDrawingCoordinates(receipt, setup, "Reviewer") };
  }
  const [base, returned] = await Promise.all([pin("01", 0), pin("02", 200)]);
  const proposal = { toleranceMm: 0.1, lines: [{ id: "new-wall-edge", targetLayer: "S-WALL", startMm: point(0, 200), endMm: point(1000, 200) }] };
  const payload = JSON.stringify(JSON.stringify({ base, returned, proposal }));
  const source = `
    import { defineScript, documents } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
      const { base, returned, proposal } = JSON.parse(${payload});
      const preview = documents.previewDxfProposal(base, proposal);
      ctx.report("Review only", preview.receipt);
      ctx.report("Return evidence", documents.reviewDxfProposal(base, returned, proposal, preview.receipt.approvalId));
    } });
  `;
  const model = { modelId, revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const result = await runScriptThroughCoreTools(model, source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  expect(result.preview).toMatchObject({
    status: "reported",
    report: [
      { label: "Review only", value: { layer: "MUTINY-PROPOSED", source: { sha256: base.receipt.source.digest } } },
      { label: "Return evidence", value: { applied: false, rows: [{ id: "new-wall-edge", status: "matched-in-return" }] } },
    ],
  });
  expect(result.preview?.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
