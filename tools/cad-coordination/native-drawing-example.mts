/**
 * Write the synthetic inputs for the local native drawing proposal walkthrough.
 * No preview or approval is automatic. Pass a new directory.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  acceptDrawingCoordinates, asRevision, DEFAULT_SETTINGS, drawingSiteAlignment,
  intakeDrawing, planCommit, siteOf, withUpgradePolicy, type DrawingCoordinateSetup, type ModelState,
} from "@permitzip/bim-kernel";

const directory = process.argv[2];
if (!directory || process.argv.length !== 3) throw new Error("Use a new directory: node --import tsx tools/cad-coordination/native-drawing-example.mts <directory>");
await mkdir(directory);
const text = (name: string, value: unknown) => writeFile(join(directory, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const at = "2026-12-04T00:00:00Z";
const pt = (x: number, y: number, z = 0) => ({ x, y, z });
const base: ModelState = { modelId: "native-drawing-example", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const floor = withUpgradePolicy(() => true, () => planCommit(base, [], {
  command: { type: "create_level", levelId: "upper", name: "Synthetic upper level", elevationMm: 3200 },
  baseRevision: base.revision, idempotencyKey: "illustration-floor", actor: { id: "local", name: "Local example", kind: "human" },
}, () => at));
if (!floor.ok) throw new Error(floor.error.message);

const bytes = new TextEncoder().encode([
  0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 5, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
  0, "LINE", 5, "A1", 8, "WALL-CENTRES", 10, 10, 20, 20, 11, 210, 21, 20,
  0, "LINE", 5, "A2", 8, "UNMAPPED-ANNOTATION", 10, 10, 20, 50, 11, 210, 21, 50,
  0, "LWPOLYLINE", 5, "B1", 8, "SLAB-OUTLINE", 90, 4, 70, 1, 10, 300, 20, 60, 10, 500, 20, 60, 10, 500, 20, 160, 10, 300, 20, 160,
  0, "ENDSEC", 0, "EOF", "",
].join("\n"));
const receipt = await intakeDrawing({
  source: { key: "synthetic:A01", revision: "01", name: "Synthetic architecture", discipline: "architecture", status: "current", format: "dxf" },
  bytes,
}, { async savePinnedDrawing() {} });
const setup: DrawingCoordinateSetup = {
  frame: { modelId: floor.model.modelId, levelId: "upper" }, site: drawingSiteAlignment(siteOf(floor.model), "Synthetic datum"),
  sourceUnit: "cm", sourceOrigin: pt(10, 20), modelOriginMm: pt(1000, 2000, 3200), rotationDeg: 90, tolerance: { value: 0.1, unit: "mm" },
  controlPoints: [
    { id: "A", source: pt(10, 20), expectedSharedMm: { eastWest: 1000, northSouth: 2000, elevation: 3200 } },
    { id: "B", source: pt(210, 20), expectedSharedMm: { eastWest: 1000, northSouth: 4000, elevation: 3200 } },
    { id: "C", source: pt(10, 120), expectedSharedMm: { eastWest: 0, northSouth: 2000, elevation: 3200 } },
  ],
};
await Promise.all([
  writeFile(join(directory, "drawing.dxf"), bytes, { flag: "wx" }),
  text("base.model.json", floor.model), text("receipt.json", receipt), text("coordinates.json", acceptDrawingCoordinates(receipt, setup, "Synthetic review")),
  text("mapping.json", {
    layers: [
      { layer: "WALL-CENTRES", kind: "wall", thickness: { value: 20, unit: "cm" }, height: { value: 3, unit: "m" } },
      { layer: "SLAB-OUTLINE", kind: "slab", thickness: { value: 150, unit: "mm" } },
    ],
    select: ["handle:A1", "handle:B1"],
  }),
]);
console.log(`Wrote the native-drawing example to ${directory}. No coordination project or native element was created. Follow docs/NATIVE-DRAWING-PROPOSALS.md.`);
