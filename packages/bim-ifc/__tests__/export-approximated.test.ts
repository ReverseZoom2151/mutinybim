/** @jest-environment node */
// @mutinybim-bare-kernel
/**
 * #2155: the IFC writer names each element it writes other than as the model has it (`approximated`), as it decides:
 * a proxy, an adjusted predefined type, a placeholder body, no body, or a modelled solid as triangles. The same list is
 * on the export row, so the read and the file's answer can't disagree.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { exportIfc } from "../src";
import { reportIfc } from "../src/export";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const options = { project: { id: PROJECT_ID, name: "Synthetic kitchen" }, timeStamp: TIME_STAMP };

function withLostWallClass() {
  const model = syntheticModel();
  const wall = model.elements["wall-1"];
  if (wall?.kind !== "wall") throw new Error("Expected a fixture wall");
  const second = asElementId("wall-2");
  return {
    ...model,
    elements: {
      ...model.elements,
      [wall.id]: { ...wall, classId: "arch.wall" },
      [second]: { ...wall, id: second, classId: "arch.wall", start: { x: 0, y: 4000 }, end: { x: 8000, y: 4000 } },
    },
  };
}

test("names each wall written as a proxy for a class the host lacks, with why, and never a wall it writes as IfcWall", () => {
  const lost = exportIfc({ ...options, model: withLostWallClass() }).report;
  const walls = lost.approximated.filter((a) => a.elementId.startsWith("wall-"));
  expect(walls).toEqual([
    { elementId: "wall-1", ifcClass: "IfcBuildingElementProxy", kind: "proxy", why: 'wall-1: written as IfcBuildingElementProxy because class "arch.wall" is unavailable' },
    { elementId: "wall-2", ifcClass: "IfcBuildingElementProxy", kind: "proxy", why: 'wall-2: written as IfcBuildingElementProxy because class "arch.wall" is unavailable' },
  ]);
  // Every element named is in the file, under the class the file counts, sorted by id; a warning gives the same words.
  for (const a of lost.approximated) {
    expect(lost.globalIds[a.elementId]).toBeDefined();
    expect(lost.byEntity[a.ifcClass]).toBeGreaterThan(0);
  }
  const ids = lost.approximated.map((a) => a.elementId);
  expect(ids).toEqual([...ids].sort());
  for (const a of lost.approximated) expect(a.why.startsWith(`${a.elementId}: `)).toBe(true);
  // A part whose one solid is a box is written as that box: nothing approximated.
  expect(lost.approximated.some((a) => a.elementId === "ahu-1")).toBe(false);

  installFirstPartyAddOns();
  const typed = exportIfc({ ...options, model: withLostWallClass() }).report;
  expect(typed.byEntity.IfcWall).toBe(2);
  expect(typed.approximated.some((a) => a.elementId.startsWith("wall-"))).toBe(false);
});

test("the report-only run and the export row give the same list as the file's own report", () => {
  installFirstPartyAddOns();
  const model = withLostWallClass();
  const written = exportIfc({ ...options, model }).report;
  expect(reportIfc({ ...options, model }).report.approximated).toEqual(written.approximated);
  const row = exportTo("ifc", { model, project: options.project, timeStamp: TIME_STAMP, scope: { kind: "model" } }).row;
  expect(row.schema).toBe("IFC4X3_ADD2");
  expect(row.coverage).toEqual(written.coverage);
  expect(row.approximated).toEqual(written.approximated.map((a) => ({ elementId: a.elementId, entity: a.ifcClass, kind: a.kind, why: a.why })));
});

test("identifies the ordinary swing door simplified to a box in both reports", () => {
  installFirstPartyAddOns();
  const m = twoLevels("plain-door-ifc");
  m.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w1", s: 3000, side: 1, size: { widthMm: 800, heightMm: 2032 } });
  const input = { ...options, model: m.head };
  const report = exportIfc(input).report;
  expect(report.approximated).toContainEqual(expect.objectContaining({ elementId: "d1", ifcClass: "IfcDoor", kind: "placeholder_body" }));
  expect(reportIfc(input).report.approximated).toEqual(report.approximated);
});
