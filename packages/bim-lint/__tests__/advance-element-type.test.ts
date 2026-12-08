/**
 * @jest-environment node
 *
 * An engine told what an edit changed (`advance`) finds what a fresh engine
 * finds when the edit is to a shared `element_type`: a steel beam's body
 * depth comes from its type's section, so changing the type's section
 * (known, then unknown, then known again) changes where the beam's underside
 * is, though only the type's id is in the change set.
 */
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { LintEngine } from "../src";
import { config, FT, Model, SUPPLY } from "./fixtures";

const ids = (findings: ReadonlyArray<{ id: string }>) => findings.map((f) => f.id).sort();

describe("advance equals a full rebuild after an element type edit", () => {
  // Element types need a server that stores them: the in-test sequencer is one.
  it("a beam type's section known -> unknown -> known", () => withUpgradePolicy(() => true, () => {
    const m = new Model();
    const engine = new LintEngine();
    engine.build(m.head);
    const cfg = config({ ruleset: "issue" });
    const step = (changed: string[]) => {
      engine.advance(m.head, changed);
      const fresh = new LintEngine();
      fresh.build(m.head);
      const found = ids(engine.check({ config: cfg }));
      expect(found).toEqual(ids(fresh.check({ config: cfg })));
      return found;
    };
    const beamHit = (found: readonly string[]) => found.some((f) => f.startsWith("clash-hard:") && f.includes("bm-1"));

    step(m.ok({ type: "create_element_type", typeId: "bt-1", name: "Floor beam", forKinds: ["beam"], values: { "struct.section": "W24x55" } }));
    step(m.ok({ type: "create_element", elementId: "bm-1", levelId: "lvl-1", kind: "beam", classId: "struct.beam_steel", typeId: "bt-1", placement: { kind: "line", start: { x: 0, y: 20 * FT }, end: { x: 40 * FT, y: 20 * FT } } }));
    step(m.ok({ type: "set_element_placement", elementId: "bm-1", placement: { kind: "line", levelId: "lvl-1", start: { x: 0, y: 20 * FT }, end: { x: 40 * FT, y: 20 * FT }, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center", vertical: "top" } }));
    // A duct crossing under the beam: inside a W24x55 (about 600 mm deep), clear of the 400 mm body an unknown section gets.
    const known = step(m.duct("sa", SUPPLY, [[20, 0], [20, 40]], 10));
    expect(beamHit(known)).toBe(true);

    const unknown = step(m.ok({ type: "set_element_values", elementIds: ["bt-1"], values: { "struct.section": "NOT-A-SECTION" } }));
    expect(beamHit(unknown)).toBe(false);

    const again = step(m.ok({ type: "set_element_values", elementIds: ["bt-1"], values: { "struct.section": "W24x55" } }));
    expect(beamHit(again)).toBe(true);
  }));
});
