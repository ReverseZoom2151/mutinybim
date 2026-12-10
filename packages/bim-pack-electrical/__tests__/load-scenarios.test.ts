/**
 * @jest-environment node
 *
 * Declared simultaneous-load scenarios on `electrical.loads`: each scenario
 * totals the circuits it names, times its declared coincidence, plus any
 * declared starting load, worked by hand below on the reference building's
 * H1 (277/480 V 3-phase, so 1 A = sqrt(3) x 480 = 831.38 VA). Missing
 * circuits and loads with nothing to count stay unresolved; no rating is chosen.
 */
import { ELECTRICAL_SCRIPT_READS } from "@permitzip/bim-pack-electrical";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import type { ModelState } from "@permitzip/bim-kernel";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

type Row = { name: string; connectedVa: number; coincidence: number; inrushVa: number | null; simultaneousVa: number | null; simultaneousA: number | null; unresolved: string[]; circuits: { linkId: string }[] };
type Answer = { refused?: string; connectedVa?: number; scenarios?: { purpose: string; rows: Row[]; largest: string | null; notes: string[] } };

const loads = (model: ModelState, input: unknown, scope?: PackReadScope) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!.run(model, input, scope) as Answer;

const SUMMER = { name: "Summer peak", circuits: ["H1-1,3,5", "c-rtu2", "h1-13", "H1-15"], coincidence: 0.9, inrush_va: 6000, basis: "Mechanical schedule rev B, reviewed" };
const KITCHEN = { name: "Kitchen service", circuits: ["H1-7,9,11", "H1-19,21,23", "H1-13", "H1-15", "H1-17"], coincidence: 1, basis: "Kitchen operator's stated hours" };

describe("electrical.loads: declared simultaneous-load scenarios", () => {
  const b = referenceBuilding();

  it("totals two scenarios independently and names the larger, without choosing a rating", () => {
    const answer = loads(b.head, { panel: "H1", scenarios: [SUMMER, KITCHEN] });
    expect(answer.connectedVa).toBeCloseTo(60_500, 6);
    const [summer, kitchen] = answer.scenarios!.rows;
    // (24,000 + 15,000 + 800 + 800) x 0.9 + 6,000 = 42,540 VA; / 831.38 = 51.2 A.
    expect(summer).toMatchObject({ connectedVa: 40_600, coincidence: 0.9, inrushVa: 6000, simultaneousVa: 42_540, simultaneousA: 51.2, unresolved: [] });
    expect(summer?.circuits.map((c) => c.linkId)).toEqual(["c-rtu1", "c-rtu2", "c-lt1", "c-lt2"]);
    // (10,000 + 9,000 + 800 + 800 + 900) x 1 = 21,500 VA, no starting load declared; / 831.38 = 25.9 A.
    expect(kitchen).toMatchObject({ connectedVa: 21_500, inrushVa: null, simultaneousVa: 21_500, simultaneousA: 25.9, unresolved: [] });
    expect(answer.scenarios).toMatchObject({ purpose: "declared_assumptions", largest: "Summer peak" });
    expect(answer.scenarios!.notes.join(" ")).toMatch(/not a code demand calculation/);
    expect(JSON.stringify(answer.scenarios)).not.toMatch(/ratingA|feederType|breaker size/i);
  });

  it("leaves a scenario unresolved when a circuit is missing or serves a load with nothing to count", () => {
    const missing = loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: ["H1-1,3,5", "H1-99"] }, KITCHEN] });
    expect(missing.scenarios!.rows[0]).toMatchObject({ simultaneousVa: null, simultaneousA: null, unresolved: [expect.stringContaining("H1-99")] });
    expect(missing.scenarios!.largest).toBeNull();

    const unknown = referenceBuilding();
    unknown.place("rtu9", "mech3", { voltage: 460 }, "RTU-9");
    unknown.ok({ type: "create_service_link", linkId: "c-rtu9", sourceId: "h1", positions: [25, 27, 29], members: [{ elementId: "rtu9" }] });
    const row = loads(unknown.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: [...SUMMER.circuits, "c-rtu9"] }] }).scenarios!.rows[0];
    expect(row).toMatchObject({ simultaneousVa: null, unresolved: [expect.stringMatching(/no load to count/)] });
  });

  it("refuses scenarios without a declared coincidence and basis, or with the same name", () => {
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, coincidence: 1.5 }] }).refused).toMatch(/coincidence/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ name: "x", circuits: ["H1-13"], coincidence: 1 }] }).refused).toMatch(/basis/);
    expect(loads(b.head, { panel: "H1", scenarios: [SUMMER, { ...KITCHEN, name: "summer PEAK" }] }).refused).toMatch(/own name/);
    expect(loads(b.head, { panel: "H1" }).scenarios).toBeUndefined();
  });

  it("does not compute a total from an incomplete snapshot and does not change ordinary reads", () => {
    const scope = { holdsAll: (kind: string) => kind !== "part_type" };
    expect(loads(b.head, { panel: "H1", scenarios: [SUMMER] }, scope).refused).toMatch(/partial inventory/);
    expect(loads(b.head, { panel: "H1" }, scope).scenarios).toBeUndefined();
  });

  it("keeps explicitly zero coincidence and tied largest reported values distinct from unresolved loads", () => {
    const zero = { ...SUMMER, coincidence: 0, inrush_va: 0 };
    const equal = loads(b.head, { panel: "h1", scenarios: [zero, { ...zero, name: "Equal" }] });
    expect(equal.scenarios).toMatchObject({ largest: null, largestCandidates: [zero.name, "Equal"] });
    expect(equal.scenarios?.rows.map((row) => row.simultaneousVa)).toEqual([0, 0]);
    expect(equal.scenarios).toMatchObject({ reviewedModel: { id: b.head.modelId, revision: b.head.revision }, panelId: "h1" });
  });
});
