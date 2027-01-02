/** @jest-environment node */
// G-969 (#5279, slice 6): the synthetic room's wall candidates joined before placement, and the sheet that prints them.
import { buildSheetSceneFor, joinWallCandidates, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { copyOfShowcase, SCAN_JOIN_SHOWCASE_SHEET } from "../src/seed";
import { showcaseScanCandidates } from "../src/seed/showcase-scan";
import { showcaseScanJoin, showcaseScanJoinReportRows } from "../src/seed/showcase-scan-join";

it("merges the partition across its door and closes every corner and T", () => {
  const candidates = showcaseScanCandidates();
  const join = showcaseScanJoin(candidates);
  expect(join.walls).toHaveLength(5);
  // The partition, candidates 5 and 6, is one wall from the south wall's axis to the north wall's.
  const partition = join.walls.find((w) => w.sources.length === 2)!;
  expect(partition.sources).toEqual([4, 5]);
  expect(partition.thicknessMm).toBe(100);
  expect(join.junctions.map((j) => j.kind).sort()).toEqual(["L", "L", "L", "L", "T", "T"]);
  expect(join.open).toEqual([]);
  for (const t of join.junctions.filter((j) => j.kind === "T")) expect(t.walls[0]).toBe(join.walls.indexOf(partition));
  // Each corner and T end moved a few mm, the partition's ends about 100 mm.
  const moves = join.actions.flatMap((a) => (a.kind === "snap" ? [a.movedMm] : []));
  expect(moves.filter((d) => d > 50)).toHaveLength(2);
  expect(moves.filter((d) => d <= 10).length).toBeGreaterThanOrEqual(6);
});

it("leaves the door's two ends open at the default gap", () => {
  const plain = joinWallCandidates(showcaseScanCandidates());
  expect(plain.walls).toHaveLength(6);
  expect(plain.open).toHaveLength(2);
  expect(plain.open.every((e) => Math.abs(e.at.x + 56500) <= 2)).toBe(true);
});

it("prints G-969 with both tables in the Showcase", () => {
  const model = copyOfShowcase("showcase-scan-join");
  expect(model.elements[SCAN_JOIN_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-969" });
  expect(sheetProof(model, SCAN_JOIN_SHOWCASE_SHEET).findings).toEqual([]);
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_JOIN_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\s+/gu, " ");
  expect(svg).toMatch(/SCAN WALLS JOINED/u);
  expect(svg).toMatch(/MERGED/u);
  expect(svg).toMatch(/T JUNCTION/u);
  expect(svg).toMatch(/L JUNCTION/u);
  expect(svg).toMatch(/Every end meets another wall/iu);
  expect(showcaseScanJoinReportRows().at(-1)).toMatchObject({ what: "OPEN ENDS", walls: "None" });
}, 300_000);
