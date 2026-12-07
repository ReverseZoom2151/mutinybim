/**
 * @jest-environment node
 *
 * 4D playback in the live model: with a playback date, work whose
 * construction stage is planned to start later is not drawn, work under way
 * draws halftone, and work due by then draws as usual. Elements in no dated
 * stage are not narrowed. The open view's own switches still apply. Without
 * a date nothing changes.
 *
 * Fails on the old viewer: the live model ignored the date and drew every
 * stage's work on every day.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { BimElement, ModelState, ViewElement } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveDisplayOf } from "../src/live-display";

installFirstPartyAddOns();

function model(): ModelState {
  const m = twoLevels("live-4d");
  const wall = (id: string, y: number) => m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
  wall("w-shell", 0);
  wall("w-enclosure", 3000);
  wall("w-unstaged", 6000);
  m.ok({ type: "add_construction_stage", stageId: "st-shell", name: "Shell", plannedStart: "2027-03-01", plannedFinish: "2027-04-15" });
  m.ok({ type: "add_construction_stage", stageId: "st-enclosure", name: "Enclosure", plannedStart: "2027-04-15", plannedFinish: "2027-06-01" });
  m.ok({ type: "set_construction_stage", elementIds: ["w-shell"], stageId: "st-shell" });
  m.ok({ type: "set_construction_stage", elementIds: ["w-enclosure"], stageId: "st-enclosure" });
  return m.head as ModelState;
}

function el(m: ModelState, id: string): BimElement {
  const found = m.elements[id];
  if (!found) throw new Error(`no ${id}`);
  return found;
}

const SHOW = { visible: true, halftone: false, dashed: false };
const TONE = { visible: true, halftone: true, dashed: false };
const HIDE = { visible: false, halftone: false, dashed: false };

describe("live 4D playback: the 3D model follows the planned date", () => {
  it("hides work not yet started and tones work under way", () => {
    const m = model();
    const resolve = liveDisplayOf(m, { plannedDate: "2027-03-10" }, null);
    expect(resolve?.(el(m, "w-shell"))).toEqual(TONE);
    expect(resolve?.(el(m, "w-enclosure"))).toEqual(HIDE);
    expect(resolve?.(el(m, "w-unstaged"))).toEqual(SHOW);
  });

  it("draws everything due by the date as usual", () => {
    const m = model();
    const resolve = liveDisplayOf(m, { plannedDate: "2027-06-01" }, null);
    for (const id of ["w-shell", "w-enclosure", "w-unstaged"]) expect(resolve?.(el(m, id))).toEqual(SHOW);
  });

  it("before the first start, only unstaged work shows", () => {
    const m = model();
    const resolve = liveDisplayOf(m, { plannedDate: "2027-01-01" }, null);
    expect(["w-shell", "w-enclosure", "w-unstaged"].map((id) => resolve?.(el(m, id)).visible)).toEqual([false, false, true]);
  });

  it("the open view's switches still hide a category on the playback date", () => {
    const m = model();
    const view: Pick<ViewElement, "props"> = { props: { hiddenCategories: ["walls"] } };
    expect(liveDisplayOf(m, { plannedDate: "2027-06-01" }, view)?.(el(m, "w-shell")).visible).toBe(false);
  });

  it("without a date, or with a date that is not a day, nothing is narrowed", () => {
    const m = model();
    expect(liveDisplayOf(m, null, null)).toBeNull();
    const notADay = liveDisplayOf(m, { plannedDate: "soon" }, null);
    for (const id of ["w-shell", "w-enclosure", "w-unstaged"]) expect(notADay?.(el(m, id))).toEqual(SHOW);
  });
});
