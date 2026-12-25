/**
 * @jest-environment node
 *
 * The one-page site summary (#2276): four blocks from reads that exist. Each
 * figure carries its source and state; a missing input reads "not set" in words,
 * an unstated source reads "unverified", amounts are withheld unless asked for,
 * and carbon is never a number. No verdict anywhere.
 */
import type { ProFormaReport, SiteSummaryBlock, SiteSummaryZoningRead } from "../src";
import { siteSummary, siteSummaryBlockLines, siteSummaryNoteCommands } from "../src";

const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const BASIS = { modelId: "site-summary-test", revision: 42 };

function zoning(over: Partial<SiteSummaryZoningRead> = {}): SiteSummaryZoningRead {
  return {
    parcelId: "parcel-1", parcelName: "Lot 7", zoningDistrict: "R-4",
    totalGfaSqFt: 30_000, providedFar: 1.5, maxFar: 2, passFar: true,
    imperviousBreakdown: { imperviousPct: 55, maxImperviousPct: 70, passImpervious: true },
    openSpace: { openSpacePct: 25, minOpenSpacePct: 20, passOpenSpace: true },
    parking: { providedTotal: 30, requiredTotal: 36, ratioPer1000Sf: 1.2, passParking: false, providedAda: 2, providedAdaVan: 1, requiredAda: 2, requiredAdaVan: 1, passAda: true },
    setbacks: { frontFt: 20, sideFt: 5, rearFt: null, encroachments: [], passSetbacks: true },
    easements: [{}], passEasements: true,
    ...over,
  };
}

function proForma(over: Partial<ProFormaReport["total"]> = {}, warnings = 0): ProFormaReport {
  return {
    basis: BASIS, currency: "USD", columnBy: "none", columns: [],
    total: { units: 24, totalDevelopmentCost: usd(9_000_000), yieldOnCost: 0.0625, residualLandValue: usd(1_250_000), ...over } as ProFormaReport["total"],
    areas: [], sources: [{ quantity: "units", column: "all", use: "residential", source: "model", count: 24 }],
    warnings: Array.from({ length: warnings }, (_, i) => ({ code: "w", message: `warning ${i}` })) as unknown as ProFormaReport["warnings"],
    assumptions: { capRate: 0.06, vacancy: 0.05, softCostShare: 0.25, targetProfit: null },
    table: { header: [], rows: [] },
  } as ProFormaReport;
}

const block = (blocks: readonly SiteSummaryBlock[], name: SiteSummaryBlock["name"]) => blocks.find((b) => b.name === name)!;

describe("site summary blocks", () => {
  it("lists every control with limit, value, result and source; verified ones are computed", () => {
    const s = siteSummary({
      basis: BASIS, zoning: zoning(), proForma: proForma(), showAmounts: true,
      sources: { far: { source: "Code 4.2", verified: true }, impervious: { source: "Code 4.3", verified: true }, openSpace: { source: "Code 4.4", verified: true },
        parking: { source: "Code 6.1", verified: true }, ada: { source: "ADA 208.2", verified: true }, setbacks: { source: "Code 4.5", verified: true }, easements: { source: "Plat", verified: true } },
    });
    const z = block(s.blocks, "zoning");
    expect(z.state).toBe("computed");
    expect(z.rows.map((r) => r.key)).toEqual(["far", "impervious", "openSpace", "parking", "ada", "setbacks", "easements"]);
    expect(z.rows[0]).toEqual({ key: "far", label: "Floor area ratio", limit: "max 2.00", value: "1.50", result: "meets", source: "Code 4.2", state: "computed" });
    expect(z.rows.find((r) => r.key === "parking")).toMatchObject({ limit: "36 required", value: "30 provided", result: "does_not_meet" });
    expect(z.rows.find((r) => r.key === "setbacks")).toMatchObject({ limit: "front 20 ft, side 5 ft", value: "no footprint crosses" });
    expect(s.parcel).toEqual({ id: "parcel-1", name: "Lot 7", district: "R-4" });
    expect(block(s.blocks, "cost").rows.map((r) => r.value)).toEqual(["$9,000,000.00", "6.25%", "$1,250,000.00"]);
  });

  it("marks a control without a stated, verified source as unverified, with its figures", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), sources: { far: { source: "Code 4.2" } } });
    const z = block(s.blocks, "zoning");
    expect(z.state).toBe("unverified");
    expect(z.rows[0]).toMatchObject({ source: "Code 4.2", state: "unverified", value: "1.50", result: "meets" });
    expect(z.rows[1]).toMatchObject({ source: "Impervious limit stored on the parcel", state: "unverified" });
    expect(z.notes.join(" ")).toContain("Not checked against the code: Floor area ratio");
  });

  it("prints a control with no limit as not set, with no result", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning({ maxFar: null }) });
    const far = block(s.blocks, "zoning").rows[0]!;
    expect(far).toMatchObject({ limit: null, result: null, state: "not_set" });
    expect(block(s.blocks, "zoning").state).toBe("not_set");
    expect(siteSummaryBlockLines(block(s.blocks, "zoning"), 0).map((l) => l.text).join("\n")).toContain("no limit set   /   1.50   /   no result");
  });

  it("says not set in words when there is no parcel, no floors or no pro forma", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning({ parcelId: null, totalGfaSqFt: 0 }) });
    expect(block(s.blocks, "zoning")).toMatchObject({ state: "not_set", rows: [] });
    expect(block(s.blocks, "zoning").notes[0]).toContain("No parcel");
    const y = block(s.blocks, "yield");
    expect(y.state).toBe("not_set");
    expect(y.rows.map((r) => [r.key, r.value, r.state])).toEqual([
      ["gross_area", "Not set: no floors drawn", "not_set"],
      ["units", "Not set: no pro forma given", "not_set"],
      ["stalls", "30", "computed"],
    ]);
    const c = block(s.blocks, "cost");
    expect(c.state).toBe("not_set");
    expect(c.rows.every((r) => r.state === "not_set" && !/\d/.test(r.value))).toBe(true);
    expect(s.parcel).toBeNull();
  });

  it("withholds the amounts by default and names the pro forma's warnings", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma({}, 2) });
    const c = block(s.blocks, "cost");
    expect(c.state).toBe("withheld");
    expect(c.rows.map((r) => r.value)).toEqual(["Withheld", "Withheld", "Withheld"]);
    expect(c.notes.join(" ")).toContain("2 warnings");
    expect(JSON.stringify(c)).not.toContain("9,000,000");
  });

  it("gives no yield on cost when the cost is zero, and no units when none are drawn or assumed", () => {
    const pf = { ...proForma({ yieldOnCost: null, units: 0 }), sources: [{ quantity: "units", column: "all", use: "residential", source: "none", count: 0 }] } as ProFormaReport;
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: pf, showAmounts: true });
    expect(block(s.blocks, "cost").rows[1]).toMatchObject({ value: "Not set: total development cost is zero", state: "not_set" });
    expect(block(s.blocks, "yield").rows[1]).toMatchObject({ value: "Not set: no units drawn or assumed", state: "not_set" });
  });

  it("never prints a number for carbon, and gives no verdict", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma(), showAmounts: true });
    const carbon = block(s.blocks, "carbon");
    expect(carbon).toMatchObject({ state: "not_estimated", rows: [{ value: "Not estimated", state: "not_estimated" }] });
    expect(/\d/.test(carbon.rows[0]!.value)).toBe(false);
    const text = siteSummaryNoteCommands(s, "sheet-1", "ss").map((c) => JSON.stringify(c)).join("\n");
    expect(text).toContain("No verdict.");
    expect(text).toContain("revision 42");
    expect(text).not.toMatch(/\b(GO|NO GO|RECOMMEND)\b/);
  });

  it("stacks one note per block between a title and a footer, with unique ids", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma() });
    const notes = siteSummaryNoteCommands(s, "sheet-1", "ss") as unknown as { itemId: string; at: { y: number } }[];
    expect(notes.map((n) => n.itemId)).toEqual(["ss-title", "ss-scope", "ss-zoning", "ss-yield", "ss-cost", "ss-carbon", "ss-footer"]);
    for (let i = 1; i < notes.length; i++) expect(notes[i]!.at.y).toBeGreaterThan(notes[i - 1]!.at.y);
  });
});
