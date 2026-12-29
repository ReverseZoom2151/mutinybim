/**
 * @jest-environment node
 *
 * The zoning envelope's height (#2148, second slice): a height cap with its
 * source and a stated base gives the envelope solid, the buildable footprint
 * up to the cap. A massing group is checked against the cap the way the
 * massing fit (`civil.massing_fit`) measures it, and both reads agree. Nothing
 * is assumed: a cap with no base, or a base on a massing that isn't named,
 * leaves the envelope not checked.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, renderCalcBlock, sceneToSvg, sheetDependsOn, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { evaluateMassingFit } from "../src/massing-fit";
import { SITE_LAYOUT_CLASS } from "../src/site-layout";
import { evaluateUncheckedZoningEnvelope, type ZoningEnvelopeInput, type ZoningEnvelopeResult } from "../src/zoning-envelope";
import { ZONING_ENVELOPE_SHEET, zoningEnvelopeInputFromSheet, zoningEnvelopeSheetOptions, zoningEnvelopeSheetSpec } from "../src/zoning-envelope-sheet";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;
const ft = (mm: number | null | undefined) => (mm === null || mm === undefined ? null : Math.round((mm / FT) * 1000) / 1000);

let floorN = 0;
/** A slab in group `g` whose top is `topFt` above the level. */
const slab = (g: string, outline: readonly { x: number; y: number }[], topFt: number, use = "residential", id = `${g}-slab-${++floorN}`) => [
  { type: "create_element", elementId: id, levelId: "lvl", kind: "slab", placement: { kind: "area", outline }, baseOffsetMm: topFt * FT, size: { thicknessMm: 300 }, values: { "struct.occupancy": use } },
  { type: "assign_elements_to_group", groupId: g, ids: [id] },
];

/** A 100 × 200 ft lot with its drawn setback zone, and a group holding three floors 12 ft apart and a roof at 36 ft. */
function site(modelId: string, extra: readonly unknown[] = []): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: rect(0, 0, 100, 200) } },
    { type: "create_zone", zoneId: "drawn", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(5, 20, 95, 185) } },
    { type: "create_group", groupId: "opt", name: "Option A" },
    ...slab("opt", rect(10, 30, 90, 150), 0, "retail"),
    ...slab("opt", rect(10, 30, 90, 150), 12),
    ...slab("opt", rect(10, 30, 90, 150), 24),
    ...slab("opt", rect(10, 30, 90, 150), 36, "struct.roof_ordinary"),
    ...extra,
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });
const setbacks = { front: { valueMm: 20 * FT, ...src("front") }, side: { valueMm: 5 * FT, ...src("side") }, rear: { valueMm: 15 * FT, ...src("rear") } };
const BASE: ZoningEnvelopeInput = { parcelId: "parcel", display: "imperial", edges: ["front", "side", "rear", "side"], setbacks };
const cap = (valueFt: number, measuredFrom?: NonNullable<ZoningEnvelopeInput["height"]>["measuredFrom"], verified = true) => ({
  valueMm: valueFt * FT, source: "Test table, height", verified, ...(measuredFrom === undefined ? {} : { measuredFrom }),
});

function run(model: ModelState, input: Partial<ZoningEnvelopeInput> = {}): ZoningEnvelopeResult {
  const out = evaluateUncheckedZoningEnvelope(model, { ...BASE, ...input }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

describe("zoning envelope height", () => {
  test("a cap from a stated datum gives the envelope solid: the footprint up to the cap", () => {
    const env = run(site("zh-solid"), { height: cap(40, { elevationMm: 0, source: "Survey datum, average grade" }) });
    expect(env.state).toBe("derived");
    expect(env.height).toMatchObject({ measuredFrom: "datum", baseSource: "Survey datum, average grade", verified: true });
    expect(ft(env.height?.topMm)).toBe(40);
    expect(env.solid?.footprint).toEqual(env.footprint);
    expect([ft(env.solid?.baseMm), ft(env.solid?.topMm), ft(env.solid?.heightMm)]).toEqual([0, 40, 40]);
    // 90 × 165 ft footprint, 40 ft tall.
    expect(Math.round((env.solid?.volumeMm3 ?? 0) / (SF * FT))).toBe(14_850 * 40);
    expect(env.massing).toBeNull();
  });

  test("left out, there is no solid and nothing changes; a cap with no base is a missing input, never a default", () => {
    const without = run(site("zh-none"));
    expect([without.state, without.height, without.solid, without.massing]).toEqual(["derived", null, null, null]);
    const noBase = run(site("zh-nobase"), { height: cap(40) });
    expect(noBase.state).toBe("not_checked");
    expect(noBase.missing.join(" ")).toMatch(/height\.measuredFrom/);
    expect(noBase.height).toMatchObject({ measuredFrom: null, baseMm: null, topMm: null });
    expect(noBase.solid).toBeNull();
    expect(noBase.footprint?.length).toBe(4);
    const noGroup = run(site("zh-nogroup"), { height: cap(40, "lowest_floor") });
    expect(noGroup.missing.join(" ")).toMatch(/massingGroupId/);
    expect(noGroup.solid).toBeNull();
  });

  test("an unverified cap shows the solid but leaves the envelope not checked", () => {
    const env = run(site("zh-unverified"), { height: cap(40, { elevationMm: 0, source: "Grade" }, false) });
    expect(env.state).toBe("not_checked");
    expect(env.unverified).toEqual(["height cap"]);
    expect(env.solid).not.toBeNull();
    expect(env.reasons[0]).toMatch(/^Unverified: height cap\. The envelope follows from the stated setbacks and height cap/);
  });

  test("the massing is measured from its lowest floor as the massing fit measures it, and the two reads agree", () => {
    const fitInput = (capFt: number) => ({ parcelId: "parcel", groupId: "opt", display: "imperial" as const, controls: { maxHeightMm: { value: capFt * FT, ...src("height") } } });
    const inside = site("zh-inside");
    const env = run(inside, { height: cap(40, "lowest_floor"), massingGroupId: "opt" });
    const fit = evaluateMassingFit(inside, fitInput(40), WHOLE_MODEL_READ_SCOPE);
    if ("refused" in fit) throw new Error(fit.refused);
    expect(env.massing).toMatchObject({ groupName: "Option A", result: "inside", aboveIds: [], overMm: null });
    expect(env.massing?.heightMm).toBe(fit.heightMm);
    expect(fit.checks.find((c) => c.control === "height")?.result).toBe("inside");
    expect(env.massing?.message).toBe("Option A tops out 36 ft above the cap's base, within the 40 ft height cap.");
    expect([ft(env.solid?.baseMm), ft(env.solid?.topMm)]).toEqual([0, 40]);
    expect(env.height?.baseSource).toBe("Top of the lowest floor of Option A");

    // A fourth floor at 48 ft breaks the cap: both reads say by the same amount, and the envelope names the slab.
    const taller = site("zh-taller", slab("opt", rect(10, 30, 90, 150), 48, "residential", "opt-top"));
    const over = run(taller, { height: cap(40, "lowest_floor"), massingGroupId: "opt" });
    const overFit = evaluateMassingFit(taller, fitInput(40), WHOLE_MODEL_READ_SCOPE);
    if ("refused" in overFit) throw new Error(overFit.refused);
    expect(over.massing).toMatchObject({ result: "outside", aboveIds: ["opt-top"] });
    expect(over.massing?.overMm).toBe(overFit.breaches.find((b) => b.control === "height")?.overMm);
    expect(ft(over.massing?.overMm)).toBe(8);
    expect(over.massing?.message).toMatch(/8 ft over the 40 ft height cap \(1 slab above it\)/);
  });

  test("measured from a datum below the lowest floor, the same massing is taller", () => {
    const env = run(site("zh-datum"), { height: cap(40, { elevationMm: -5 * FT, source: "Average grade, 5 ft below the ground floor" }), massingGroupId: "opt" });
    expect(env.massing).toMatchObject({ result: "outside" });
    expect([ft(env.massing?.heightMm), ft(env.massing?.overMm)]).toEqual([41, 1]);
    expect([ft(env.solid?.baseMm), ft(env.solid?.topMm)]).toEqual([-5, 35]);
  });

  test("a massing group that isn't there, or a group without a cap, is not checked", () => {
    const m = site("zh-missing");
    const gone = run(m, { height: cap(40, { elevationMm: 0, source: "Grade" }), massingGroupId: "nope" });
    expect(gone.massing).toMatchObject({ result: "unknown", groupName: null });
    expect(gone.massing?.message).toMatch(/No group "nope"/);
    const noCap = run(m, { massingGroupId: "opt" });
    expect(noCap.state).toBe("not_checked");
    expect(noCap.missing.join(" ")).toMatch(/^height \(the height cap/);
    expect(noCap.massing).toMatchObject({ result: "unknown", topMm: 36 * FT });
  });

  test("the sheet round-trips the height options, prints the solid, and follows a new floor in the group", () => {
    const input: ZoningEnvelopeInput = { ...BASE, height: cap(40, "lowest_floor"), massingGroupId: "opt" };
    const { subjectId, options } = zoningEnvelopeSheetOptions(input);
    expect(options).toMatchObject({ heightMm: 40 * FT, heightSource: "Test table, height", heightVerified: true, heightFrom: "lowest_floor", massingGroupId: "opt" });
    expect(zoningEnvelopeInputFromSheet(subjectId, options)).toMatchObject({ height: input.height, massingGroupId: "opt" });
    const datum = zoningEnvelopeSheetOptions({ ...BASE, height: cap(40, { elevationMm: -FT, source: "Grade" }) }).options;
    expect(zoningEnvelopeInputFromSheet("parcel", datum)).toMatchObject({ height: { measuredFrom: { elevationMm: -FT, source: "Grade" } } });

    const spec = zoningEnvelopeSheetSpec(run(site("zh-spec"), { height: cap(40, "lowest_floor"), massingGroupId: "opt" }));
    const height = spec.sections?.find((s) => s.title === "Height and envelope solid");
    expect(height?.rows.map((r) => r[0])).toEqual(["Height cap", "Measured from", "Envelope solid", "Massing top"]);
    expect(height?.rows[2]?.[1]).toBe(`0 ft to 40 ft, ${(14_850 * 40).toLocaleString("en-US")} cf`);
    expect(height?.rows[3]?.[3]).toBe("within the cap");

    const sheetId = "report";
    const m = site("zh-watch", [
      { type: "create_sheet", sheetId, number: "C-1", name: "Parcel checks", discipline: "civil" },
      { type: "add_field_block", itemId: "report-block", sheetId, at: { x: 50, y: 60 }, textSize: 2.2, block: { subjectId, title: "Lot 7", template: "Zoning envelope", calc: { template: ZONING_ENVELOPE_SHEET.id, options } } },
    ]);
    const page = (state: ModelState) => sceneToSvg(buildSheetSceneFor(state, sheetId, { projectName: "Lot 7" }));
    const text = (state: ModelState) => withModelStatePacks(state, () => {
      const item = state.elements["report-block"];
      const spec = item?.kind === "drawing_item" ? item.block : undefined;
      if (!spec?.calc) throw new Error("no block");
      return renderCalcBlock(state, spec.calc, spec.subjectId).text;
    });
    expect(page(m)).toContain("HEIGHT AND ENVELOPE SOLID");
    expect(text(m)).toContain("| within the cap");
    const next = commit(commit(m, slab("opt", rect(10, 30, 90, 150), 48, "residential", "opt-new")[0]), slab("opt", [], 0, "", "opt-new")[1]);
    expect(sheetDependsOn(m, sheetId)("opt-new", next.elements["opt-new"])).toBe(true);
    expect(text(next)).toContain("| OVER by 8 ft");
  });
});
