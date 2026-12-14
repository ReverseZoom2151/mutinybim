/**
 * @jest-environment node
 *
 * A blocked check never reads as resolved (idea bank #187). Room 104's head
 * count is not met (two heads where three are needed). Then the hazard
 * determination the rule reads is removed, so the check can't run: its
 * required value can't be worked out. The finding stays as the last complete
 * check left it (blocking, its words, its revision and rule version) and says
 * the re-check was blocked and why. Only a complete check changes it: with
 * the hazard back and a third head the requirement is met and the finding
 * goes.
 *
 * Fails on main: the blocked re-check turned the blocking finding into a
 * warning ("nothing meets it yet"), as if the room had moved closer to
 * passing.
 */
import { unbindRequirementsSnapshot, type BimElement, type ModelState } from "../src";
import { FindingLedger } from "../src/findings/api";
import { bindModelPacks, PackSet } from "../src/packs";
import { bindStudy, floor, FT, run, ZT_PACK } from "./g7-fixtures";

const ID = "f11-blocked-check";
const HEADS = "requirement:zt.code_study:head-count:fp.head_count:S104";

beforeAll(() => {
  bindModelPacks(ID, PackSet.create([ZT_PACK]));
  bindStudy(ID);
});
afterAll(() => unbindRequirementsSnapshot(ID));

/** The same model one revision on, with `els` changed and `gone` removed (as a saved edit leaves it). */
function next(m: ModelState, els: readonly BimElement[], gone: readonly string[] = []): { model: ModelState; changed: string[] } {
  const elements: Record<string, BimElement> = { ...m.elements };
  for (const id of gone) delete elements[id];
  for (const el of els) elements[el.id] = el;
  return { model: { ...m, revision: (m.revision + 1) as ModelState["revision"], elements }, changed: [...els.map((e) => e.id as string), ...gone] };
}

function lowCeiling(): ModelState {
  return run(floor(ID), { type: "edit_ceiling", ceilingId: "CLG-104", heightMm: 8 * FT } as never);
}

describe("f11 blocked check is not resolved", () => {
  it("a check that can't run keeps the last complete result and says it was blocked", () => {
    const m0 = lowCeiling();
    const ledger = new FindingLedger();
    ledger.open(m0);
    const failed = ledger.get(HEADS);
    expect(failed).toMatchObject({ severity: "blocking", revision: m0.revision, source: { version: "1" } });
    expect(failed?.blocked).toBeUndefined();

    const hazard = m0.elements["D-haz-S104"] as BimElement;
    const { model: m1, changed } = next(m0, [], ["D-haz-S104"]);
    ledger.apply(m1, changed);
    const held = ledger.get(HEADS);
    expect(held).toMatchObject({ severity: "blocking", words: failed?.words, revision: m0.revision, source: failed?.source, subjects: failed?.subjects });
    expect(held?.blocked).toEqual({ revision: m1.revision, words: expect.stringMatching(/hazard/) });

    // Still blocked when the room itself is edited and checked again: it keeps the result it had, with the newer blocked revision.
    const { model: m2, changed: c2 } = next(m1, [{ ...(m1.elements["S104"] as BimElement), occupants: 3 } as BimElement]);
    ledger.apply(m2, c2);
    expect(ledger.get(HEADS)).toMatchObject({ severity: "blocking", revision: m0.revision, blocked: { revision: m2.revision } });

    // A complete check changes it: hazard back and a third head, the count is met and the finding goes.
    const head = { ...(m2.elements["SP-15"] as BimElement), id: "SP-16", mark: "SP-16", position: { x: 14000, y: 4000 } } as BimElement;
    const { model: m3, changed: c3 } = next(m2, [hazard, head, { ...(m2.elements["CLG-104"] as BimElement), heightMm: 10 * FT } as BimElement]);
    ledger.apply(m3, c3);
    expect(ledger.get(HEADS)).toBeUndefined();

    // A model opened while the check is blocked has no earlier result to hold: it lists what the check says.
    const fresh = new FindingLedger();
    fresh.open(m1);
    expect(fresh.get(HEADS)).toMatchObject({ severity: "warning", revision: m1.revision });
    expect(fresh.get(HEADS)?.blocked).toBeUndefined();
  });
});
