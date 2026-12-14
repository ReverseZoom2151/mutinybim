/**
 * @jest-environment node
 *
 * verifyLanded: what a save landed against what its preview said. Measured
 * from two models, sorted, and bounded (ids past the cap are counted, not
 * listed).
 */
import { DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { LANDED_FINDINGS_MAX_RECORDS, LANDED_MAX_IDS, landedDiff, verifyLanded } from "../src";

function apply(model: ModelState, commands: readonly Command[]): { model: ModelState; changedIds: string[] } {
  const changed: string[] = [];
  let m = model;
  for (const c of commands) {
    const made = executeCommand(m, c);
    if (!made.ok) throw new Error(made.error.message);
    changed.push(...made.changedIds, ...made.removedIds);
    m = made.model;
  }
  return { model: m, changedIds: changed };
}

const empty: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function levels(count: number, from = 0): Command[] {
  return Array.from({ length: count }, (_, i) => ({ type: "create_level", levelId: `lvl-${String(from + i).padStart(2, "0")}`, name: `L${from + i}`, elevationMm: (from + i) * 3000 }) as Command);
}

describe("verifyLanded", () => {
  const base = apply(empty, levels(1)).model;

  it("lists created, changed and deleted records, sorted", () => {
    const after = apply(base, [...levels(2, 5), { type: "delete_elements", ids: ["lvl-00"] } as Command]).model;
    expect(landedDiff(base, after)).toEqual({ created: ["lvl-05", "lvl-06"], changed: [], deleted: ["lvl-00"] });
  });

  it("caps listed ids and counts the rest", () => {
    const preview = apply(base, levels(1, 1));
    const after = apply(base, levels(LANDED_MAX_IDS + 3, 1)).model;
    const v = verifyLanded({ before: base, after, preview: { base, after: preview.model, changedIds: preview.changedIds } });
    expect(v.verdict).toBe("mismatch");
    expect(v.landed_not_previewed?.count).toBe(LANDED_MAX_IDS + 2);
    expect(v.landed_not_previewed?.ids).toHaveLength(LANDED_MAX_IDS);
    expect(v.reasons?.[0]).toContain("and 2 more");
    expect(verifyLanded({ before: base, after, preview: { base, after: preview.model, changedIds: preview.changedIds } })).toEqual(v);
  });

  it("on a model past the record cap it skips the findings and says so, but still compares what landed", () => {
    const level = base.elements["lvl-00"];
    if (!level) throw new Error("no lvl-00");
    const many: Record<string, unknown> = { ...base.elements };
    for (let i = 0; i < LANDED_FINDINGS_MAX_RECORDS; i++) many[`copy-${i}`] = { ...level, id: `copy-${i}` };
    const big = { ...base, elements: many } as ModelState;
    const preview = apply(big, levels(1, 1));
    const v = verifyLanded({ before: big, after: preview.model, preview: { base: big, after: preview.model, changedIds: preview.changedIds } });
    expect(v.verdict).toBe("verified");
    expect(v.landed).toEqual({ created: 1, changed: 0, deleted: 0 });
    expect(v.findings.note).toContain("Findings were not checked");
    expect(v.summary).toContain("findings not checked");
  });

  it("checks settings even when every expected record landed", () => {
    const preview = apply(base, levels(1, 1));
    const after = { ...preview.model, settings: { ...preview.model.settings, minStraightMm: 9999 } };
    expect(verifyLanded({ before: base, after, preview: { base, after: preview.model, changedIds: preview.changedIds } }))
      .toMatchObject({ verdict: "mismatch", reasons: ["Model settings differ from preview"] });
  });

  it("an apply that lands exactly the preview is verified", () => {
    const preview = apply(base, levels(2, 1));
    const v = verifyLanded({ before: base, after: preview.model, preview: { base, after: preview.model, changedIds: preview.changedIds } });
    expect(v).toMatchObject({ verdict: "verified", landed: { created: 2, changed: 0, deleted: 0 }, previewed: { created: 2, changed: 0, deleted: 0 }, preservation: { ok: true, changed_outside: 0 } });
  });
});
