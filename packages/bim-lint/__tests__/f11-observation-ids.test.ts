/**
 * @jest-environment node
 *
 * Stable finding ids apart from observation ids (idea bank #188). The lint
 * hook reports a clash after a saved edit; then the host rebuilds its lint
 * engine cold from the same model (a restart). The finding id and the
 * observation id both come back the same: the same problem, the same
 * evidence. A later edit changes the evidence (a shallower supply duct): the
 * finding id stays, the observation id is new, and the first observation's
 * id is still what it was.
 *
 * Fails on main: there is no observation id, only the finding id.
 */
import { findingObservationId } from "../../bim-kernel/src/findings/ref";
import { FindingLedger, lintFindingChange, lintFindingRef, lintFindingSource } from "../../bim-kernel/src/findings/api";
import { LintEngine, lintEdit, type Finding } from "../src";
import { config, Model, RETURN, SUPPLY } from "./fixtures";

const CFG = config();

function clash(findings: readonly Finding[]): Finding {
  const f = findings.find((x) => x.rule === "clash-hard");
  if (!f) throw new Error("no clash");
  return f;
}

describe("finding ids apart from observation ids", () => {
  it("a host rebuild keeps both; new evidence keeps the finding id and gets a new observation id", () => {
    const m = new Model();
    m.duct("ra", RETURN, [[30, 0], [30, 30]], 9);
    const warm = new LintEngine();
    warm.build(m.head);

    // The lint hook on a saved edit: the supply duct crosses the return.
    const before = m.head;
    const changed = m.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
    const block = lintEdit(warm, { before, after: m.head, changedIds: changed, options: { config: CFG }, budgetMs: Number.POSITIVE_INFINITY });
    expect(block.new.some((f) => f.rule === "clash-hard")).toBe(true);
    const seen = lintFindingRef(clash(warm.check({ config: CFG })), m.head, "main");
    const observed = findingObservationId(seen);
    expect(observed).toMatch(/^obs:/);
    expect(observed).not.toContain(seen.id);
    expect(findingObservationId({ ...seen, revision: seen.revision + 1, subjects: [...seen.subjects].reverse() })).toBe(observed);
    expect(findingObservationId({ ...seen, lineageId: "branch" })).not.toBe(observed);
    expect(findingObservationId({ ...seen, source: { ...seen.source, version: "next" } })).not.toBe(observed);
    expect(findingObservationId({ ...seen, subjects: ["a|b", "c"] })).not.toBe(
      findingObservationId({ ...seen, subjects: ["a", "b|c"] }),
    );

    // The host restarts: a cold engine built from the same model reads the same finding and the same evidence.
    const cold = new LintEngine();
    cold.build(m.head);
    const again = lintFindingRef(clash(cold.check({ config: CFG })), m.head, "main");
    expect(again.id).toBe(seen.id);
    expect(findingObservationId(again)).toBe(observed);
    const ledger = new FindingLedger({ feeds: [lintFindingSource((model) => { const e = new LintEngine(); e.build(model); return e.check({ config: CFG }); })] });
    ledger.open(m.head);
    const listed = ledger.get(seen.id);
    expect(listed && findingObservationId(listed)).toBe(observed);

    // New evidence: the supply is resized to a shallower duct, so the clash words change.
    const was = cold.check({ config: CFG });
    const segment = Object.values(m.head.elements).find((e) => e.kind === "run_segment" && e.systemId === "sys-sa");
    if (!segment) throw new Error("no supply segment");
    const moved = m.ok({ type: "resize_run", segmentId: segment.id, profile: { shape: "rect", width: 20 * 25.4, height: 8 * 25.4 } });
    cold.advance(m.head, moved);
    const now = cold.check({ config: CFG });
    const later = lintFindingRef(clash(now), m.head, "main");
    expect(later.id).toBe(seen.id);
    expect(later.words).not.toBe(seen.words);
    expect(findingObservationId(later)).not.toBe(observed);
    expect(findingObservationId(seen)).toBe(observed);
    ledger.apply(m.head, moved, new Map([["lint_rule", lintFindingChange(was, now, m.head, "main")]]));
    expect(ledger.get(seen.id)?.id).toBe(seen.id);
  });
});
