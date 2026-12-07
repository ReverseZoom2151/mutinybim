import { describe, expect, it } from "@jest/globals";
import {
  asElementId,
  asRevision,
  compareDrawingPairRevisions,
  compareUnderlayRevisions,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { parseCadFile } from "../src/read-cad";
import { extractPdfVectorsFromOps } from "../src/read-pdf";

/** [x1, y1, x2, y2, layer] in model millimetres. */
type Line = readonly [number, number, number, number, string];

const ROOM: readonly Line[] = [
  [1000, 1000, 7000, 1000, "A-WALL"],
  [7000, 1000, 7000, 5000, "A-WALL"],
  [7000, 5000, 1000, 5000, "A-WALL"],
  [1000, 5000, 1000, 1000, "A-WALL"],
  [4000, 1000, 4000, 5000, "A-GRID"],
];

/** `insunits`: 4 millimetres, 6 metres. */
function dxfOf(lines: readonly Line[], insunits = 4): Uint8Array {
  const pairs: (string | number)[][] = [[0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1015"], [9, "$INSUNITS"], [70, insunits], [0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]];
  for (const [x1, y1, x2, y2, layer] of lines) pairs.push([0, "LINE"], [8, layer], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]);
  pairs.push([0, "ENDSEC"], [0, "EOF"]);
  return Buffer.from(pairs.map((p) => p.join("\n")).join("\n") + "\n");
}

// pdfjs OPS constants, as in cad-link-and-export.test.ts.
const OPS = { save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19, stroke: 20, constructPath: 91, setStrokeRGBColor: 59 };

/** The page operators of an A3 sheet drawn at 1:100. Like most PDF writers, it strokes each line as two pieces. */
function sheet(lines: readonly Line[]): UnderlayVectorData {
  const pt = (mm: number) => ((mm / 100) * 72) / 25.4;
  const fnArray: number[] = [];
  const argsArray: unknown[] = [];
  for (const [x1, y1, x2, y2] of lines) {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    fnArray.push(OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.stroke);
    argsArray.push([pt(x1), pt(y1)], [pt(mx), pt(my)], [pt(x2), pt(y2)], []);
  }
  return extractPdfVectorsFromOps({ fnArray, argsArray }, OPS, [], 1191, 842).vectors;
}

function place(id: string, name: string, format: "dxf" | "pdf", vectors: UnderlayVectorData, hidden = false): Command[] {
  const commands: Command[] = [{
    type: "place_underlay",
    underlayId: id,
    levelId: "L1",
    source: { format, provider: "local.cad", ref: name, name, ...(format === "pdf" ? { page: 1 } : {}) },
    placement: { kind: "level", levelId: "L1" },
    calibration: format === "pdf" ? { method: "stated_scale", scale: "1:100" } : { method: "cad_units", unit: "mm" },
    vectors,
  }];
  if (hidden) commands.push({ type: "edit_underlay", underlayId: id, hidden: true });
  return commands;
}

function modelOf(commands: readonly Command[]): ModelState {
  const start: ModelState = { modelId: "revision-compare", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  return withUpgradePolicy(() => true, () => {
    let m = start;
    for (const cmd of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) {
      const res = executeCommand(m, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      m = { ...res.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

const cad = (lines: readonly Line[]) => parseCadFile(dxfOf(lines), { fileName: "A-101.dxf" }).vectors;

// Revision B: the east wall moves 600 mm east, a partition is added, and the grid line moves to another layer.
const MOVED_EAST: readonly Line[] = [
  [1000, 1000, 7600, 1000, "A-WALL"],
  [7600, 1000, 7600, 5000, "A-WALL"],
  [7600, 5000, 1000, 5000, "A-WALL"],
  [1000, 5000, 1000, 1000, "A-WALL"],
];
const REV_B_CAD: readonly Line[] = [...MOVED_EAST, [4000, 1000, 4000, 5000, "S-GRID"], [2500, 1000, 2500, 3000, "A-WALL"]];

describe("compareUnderlayRevisions", () => {
  it("lists added, removed and relayered lines of two DXF revisions in model space", () => {
    const model = modelOf([...place("a", "A-101 rev A.dxf", "dxf", cad(ROOM), true), ...place("b", "A-101 rev B.dxf", "dxf", cad(REV_B_CAD))]);
    const result = compareUnderlayRevisions(model, asElementId("a"), asElementId("b"));
    expect(result).toMatchObject({ beforeLineCount: 5, afterLineCount: 6, unchangedCount: 1, addedCount: 4, removedCount: 3, layerChangedCount: 1, truncated: false });
    expect(result.changes.find((c) => c.kind === "layer_changed")).toMatchObject({ layer: "S-GRID", previousLayer: "A-GRID" });
    expect(result.changes.filter((c) => c.kind === "added").map((c) => c.lengthMm).sort((x, y) => x - y)).toEqual([2000, 4000, 6600, 6600]);
    expect(result.changedLayers).toEqual(["A-GRID", "A-WALL", "S-GRID"]);
    expect(result.changedBounds).toEqual({ min: { x: 1000, y: 1000, z: 0 }, max: { x: 7600, y: 5000, z: 0 } });
    expect(result.summary).toBe("A-101 rev A.dxf → A-101 rev B.dxf: 4 lines added, 3 removed, 1 moved to another layer, 1 unchanged. Review the listed changes before replacing the earlier revision.");
  });

  it("matches redrawn lines within the tolerance, in either direction, across different origins and units", () => {
    // Revision B was exported in metres from another origin and redraws every line end to start, 2 mm off.
    const metres = ROOM.map(([x1, y1, x2, y2, layer]): Line => [(x2 - 500 + 2) / 1000, (y2 - 500) / 1000, (x1 - 500 + 2) / 1000, (y1 - 500) / 1000, layer]);
    const b = parseCadFile(dxfOf(metres, 6), { fileName: "b.dxf" }).vectors;
    const model = modelOf([
      ...place("a", "a.dxf", "dxf", cad(ROOM)),
      { type: "place_underlay", underlayId: "b", levelId: "L1", source: { format: "dxf", provider: "local.cad", ref: "b.dxf", name: "b.dxf" },
        placement: { kind: "level", levelId: "L1" }, calibration: { method: "cad_units", unit: "m" }, modelAt: { x: 500, y: 500 }, vectors: b } as Command,
    ]);
    expect(compareUnderlayRevisions(model, asElementId("a"), asElementId("b")).unchangedCount).toBe(5);
    const strict = compareUnderlayRevisions(model, asElementId("a"), asElementId("b"), { toleranceMm: 1 });
    // Every line sits 2 mm east, so with a 1 mm tolerance none of them is the same line.
    expect(strict).toMatchObject({ unchangedCount: 0, addedCount: 5, removedCount: 5 });
  });

  it("compares only the named layers and caps the list but not the counts", () => {
    const model = modelOf([...place("a", "a.dxf", "dxf", cad(ROOM)), ...place("b", "b.dxf", "dxf", cad(REV_B_CAD))]);
    expect(compareUnderlayRevisions(model, asElementId("a"), asElementId("b"), { layers: ["a-grid"] })).toMatchObject({ beforeLineCount: 1, afterLineCount: 0, removedCount: 1, addedCount: 0 });
    const capped = compareUnderlayRevisions(model, asElementId("a"), asElementId("b"), { maxListed: 2 });
    expect(capped.changes).toHaveLength(2);
    expect(capped).toMatchObject({ truncated: true, addedCount: 4, removedCount: 3 });
  });

  it("refuses the same underlay twice and revisions on different planes, in plain words", () => {
    const model = modelOf([
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 } as Command,
      ...place("a", "a.dxf", "dxf", cad(ROOM)),
      { ...place("b", "b.dxf", "dxf", cad(ROOM))[0], levelId: "L2", placement: { kind: "level", levelId: "L2" } } as Command,
    ]);
    expect(() => compareUnderlayRevisions(model, asElementId("a"), asElementId("a"))).toThrow("Pick two different underlays");
    expect(() => compareUnderlayRevisions(model, asElementId("a"), asElementId("b"))).toThrow("a.dxf and b.dxf are not on the same plane. Host both revisions on the same level or plane before comparing them.");
    expect(() => compareUnderlayRevisions(model, asElementId("a"), asElementId("nope"))).toThrow('Underlay "nope" was not found');
  });
});

describe("compareDrawingPairRevisions", () => {
  it("reads both revisions of a DXF and its PDF sheet and calls out a change the sheet does not show", () => {
    // The reissued sheet shows the moved east wall and adds a north arrow line, but leaves out the new partition.
    const revBSheet: readonly Line[] = [...MOVED_EAST, [4000, 1000, 4000, 5000, "x"], [6500, 6000, 6500, 6500, "x"]];
    const model = modelOf([
      ...place("cad-a", "A-101 rev A.dxf", "dxf", cad(ROOM), true),
      ...place("pdf-a", "A-101 rev A.pdf", "pdf", sheet(ROOM), true),
      ...place("cad-b", "A-101 rev B.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "A-101 rev B.pdf", "pdf", sheet(revBSheet)),
    ]);
    const result = compareDrawingPairRevisions(model, {
      before: { cad: asElementId("cad-a"), sheet: asElementId("pdf-a") },
      after: { cad: asElementId("cad-b"), sheet: asElementId("pdf-b") },
    });
    expect(result.cad).toMatchObject({ addedCount: 4, removedCount: 3, layerChangedCount: 1 });
    // Each sheet line is two pieces: the west wall and grid stay, the other walls and the north arrow change.
    expect(result.sheet).toMatchObject({ unchangedCount: 4, addedCount: 8, removedCount: 6 });
    expect(result.agreedCount).toBe(6);
    expect(result.cadOnlyCount).toBe(1);
    expect(result.cadOnly[0]).toMatchObject({ kind: "added", layer: "A-WALL", a: { x: 2500, y: 1000 }, b: { x: 2500, y: 3000 } });
    // The north arrow line, drawn on the sheet as two pieces.
    expect(result.sheetOnlyCount).toBe(2);
    expect(result.sheetOnly.map((c) => c.kind)).toEqual(["added", "added"]);
    for (const c of result.sheetOnly) expect(c.a.x).toBeCloseTo(6500, 0);
    expect(result.summary).toBe(
      "1 CAD change in A-101 rev B.dxf is not on the sheet A-101 rev B.pdf. 2 sheet changes in A-101 rev B.pdf are not in the CAD file A-101 rev B.dxf. Ask the author which file is current and for a matching reissue before replacing the earlier pair.",
    );
  });

  it("says the pair agrees when the reissued sheet shows every CAD change", () => {
    const model = modelOf([
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "b.pdf", "pdf", sheet(REV_B_CAD)),
    ]);
    const result = compareDrawingPairRevisions(model, { before: { cad: asElementId("cad-a"), sheet: asElementId("pdf-a") }, after: { cad: asElementId("cad-b"), sheet: asElementId("pdf-b") } });
    expect(result).toMatchObject({ agreedCount: 7, cadOnlyCount: 0, sheetOnlyCount: 0 });
    expect(result.summary).toBe("b.dxf and b.pdf agree: every added or removed line in one shows in the other within 50 mm.");
    expect(() => compareDrawingPairRevisions(model, { before: { cad: asElementId("pdf-a"), sheet: asElementId("cad-a") }, after: { cad: asElementId("cad-b"), sheet: asElementId("pdf-b") } }))
      .toThrow("a.pdf is a PDF file. Pair each DWG or DXF file with its PDF sheet");
  });
});
