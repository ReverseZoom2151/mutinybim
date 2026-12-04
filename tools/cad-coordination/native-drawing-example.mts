/**
 * Write the synthetic inputs for the local native drawing proposal walkthrough.
 * No preview or approval is automatic. Pass a new directory.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  acceptDrawingCoordinates, asRevision, DEFAULT_SETTINGS, drawingSiteAlignment,
  intakeDrawing, planCommit, siteOf, withUpgradePolicy, type Command, type DrawingCoordinateSetup, type ModelState,
} from "@permitzip/bim-kernel";

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { parts, units } from "@permitzip/bim-script";

const directory = process.argv[2];
const extended = process.argv[3] === "--extended";
if (!directory || process.argv.length !== (extended ? 4 : 3)) throw new Error("Use a new directory: node --import tsx tools/cad-coordination/native-drawing-example.mts <directory> [--extended]");
await mkdir(directory);
installFirstPartyAddOns();
const text = (name: string, value: unknown) => writeFile(join(directory, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const at = "2026-12-04T00:00:00Z";
const pt = (x: number, y: number, z = 0) => ({ x, y, z });
const base: ModelState = { modelId: "native-drawing-example", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const floor = withUpgradePolicy(() => true, () => planCommit(base, [], {
  command: { type: "create_level", levelId: "upper", name: "Synthetic upper level", elevationMm: 3200 },
  baseRevision: base.revision, idempotencyKey: "illustration-floor", actor: { id: "local", name: "Local example", kind: "human" },
}, () => at));
if (!floor.ok) throw new Error(floor.error.message);
let authored = floor.model;
if (extended) {
  const part = parts.part("Synthetic review fan", { type: "225 mm", category: "mechanical_equipment" });
  part.box({ length: units.mm(225), width: units.mm(225), height: units.mm(180) });
  const commands: readonly Command[] = [
    { type: "create_element_type", typeId: "review-frame", name: "W12X26", classId: "struct.beam_steel", forKinds: ["beam"],
      values: { "struct.section": "W12X26", "struct.grade": "A992" } },
    { type: "save_part_types", label: "Synthetic approved equipment type", types: [{ typeId: "review-equipment", definition: part.build() }] },
    { type: "route_run", idPrefix: "prior-supply", levelId: "upper", domain: "duct", elevationMm: 900,
      size: { shape: "rect", width: 250, height: 150 }, system: { id: "review-supply", kind: "supply_air" },
      points: [{ x: -12000, y: 2000 }, { x: -9000, y: 2000 }] },
    { type: "route_run", idPrefix: "prior-water", levelId: "upper", domain: "pipe", elevationMm: 800,
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "review-water", kind: "domestic_cold_water" },
      points: [{ x: -12000, y: 4000 }, { x: -9000, y: 4000 }] },
  ];
  for (const [i, command] of commands.entries()) {
    const result = withUpgradePolicy(() => true, () => planCommit(authored, [], {
      command, baseRevision: authored.revision, idempotencyKey: "illustration-type-and-system-" + i,
      actor: { id: "local", name: "Local example", kind: "human" },
    }, () => at));
    if (!result.ok) throw new Error(result.error.message);
    authored = result.model;
  }
}
const line = (handle: string, layer: string, x: number, y: number, x2: number, y2: number) =>
  [0, "LINE", 5, handle, 8, layer, 10, x, 20, y, 11, x2, 21, y2];

const bytes = new TextEncoder().encode([
  0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 5, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
  0, "LINE", 5, "A1", 8, "WALL-CENTRES", 10, 10, 20, 20, 11, 210, 21, 20,
  0, "LINE", 5, "A2", 8, "UNMAPPED-ANNOTATION", 10, 10, 20, 50, 11, 210, 21, 50,
  0, "LWPOLYLINE", 5, "B1", 8, "SLAB-OUTLINE", 90, 4, 70, 1, 10, 300, 20, 60, 10, 500, 20, 60, 10, 500, 20, 160, 10, 300, 20, 160,
  ...(extended ? [
    ...line("C2", "GRID-22", 20, 230, 320, 230),
    ...line("D4", "FRAMING", 120, 180, 320, 180),
    ...line("E1", "EQUIPMENT-MARKER", 420, 200, 420, 250),
    ...line("F2", "DUCT-CENTRE", 210, 280, 420, 280),
    ...line("F3", "PIPE-CENTRE", 210, 360, 420, 360),
  ] : []),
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
  text("base.model.json", authored), text("receipt.json", receipt), text("coordinates.json", acceptDrawingCoordinates(receipt, setup, "Synthetic review")),
  text("mapping.json", {
    layers: [
      { layer: "WALL-CENTRES", kind: "wall", thickness: { value: 20, unit: "cm" }, height: { value: 3, unit: "m" } },
      { layer: "SLAB-OUTLINE", kind: "slab", thickness: { value: 150, unit: "mm" } },
      ...(extended ? [
        { layer: "GRID-22", kind: "grid", label: "22" },
        { layer: "FRAMING", kind: "frame_member", typeId: "review-frame", topOffset: { value: 15, unit: "cm" } },
        { layer: "EQUIPMENT-MARKER", kind: "equipment", partTypeId: "review-equipment", baseOffset: { value: 0.25, unit: "m" } },
        { layer: "DUCT-CENTRE", kind: "route", systemId: "review-supply", centerOffset: { value: 90, unit: "cm" },
          section: { shape: "rectangular_duct", width: { value: 25, unit: "cm" }, height: { value: 150, unit: "mm" } } },
        { layer: "PIPE-CENTRE", kind: "route", systemId: "review-water", centerOffset: { value: 0.8, unit: "m" },
          section: { shape: "round_pipe", nominal: { value: 1, unit: "in" }, material: "copper" } },
      ] : []),
    ],
    select: ["handle:A1", "handle:B1", ...(extended ? ["handle:C2", "handle:D4", "handle:E1", "handle:F2", "handle:F3"] : [])],
  }),
]);
console.log(`Wrote the native-drawing example to ${directory}. No coordination project or DXF-derived native element was created. Follow docs/NATIVE-DRAWING-PROPOSALS.md.`);
