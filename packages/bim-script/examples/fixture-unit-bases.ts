/**
 * Compare synthetic fixture unit allowances. Run with npm run example -- fixture-unit-bases.
 * On Showcase the example reads P-001 without edits. On a blank model it builds
 * a five-fixture example. Neither set of allowances is a sizing standard.
 */
import { building, defineScript, equipment, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "view"], partTypes: ["*"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.find("view-fu-bases")) {
      const A: Record<string, number> = {};
      const B: Record<string, number> = {};
      for (const { definition } of ctx.model.ofKind("part_type")) {
        const { demo_fu_a, demo_fu_b } = definition.typeValues ?? {};
        if (typeof demo_fu_a === "number") A[definition.familyName] = demo_fu_a;
        if (typeof demo_fu_b === "number") B[definition.familyName] = demo_fu_b;
      }
      const result = plumbing.fixtureUnitBases(ctx, { match: "family", bases: { A, B }, printed: { A: 26, B: 32 } });
      ctx.report("Fixture units", result);
      return;
    }
    ctx.note({ publicNote: "Place five fixtures to compare two synthetic fixture unit tables." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const place = (type: string, mark: string, x: number) =>
      equipment.place(ctx, { level, type, at: { x: units.ft(x), y: units.ft(4) }, mark });
    place("builtin:plumbing-wc-flush-tank@1", "WC-1", 2);
    place("builtin:plumbing-wc-flush-tank@1", "WC-1", 6);
    place("builtin:plumbing-lavatory@1", "LAV-1", 10);
    place("builtin:plumbing-mop-sink@1", "MS-1", 14);
    place("builtin:plumbing-floor-drain@1", "FD-1", 18);
    const A = { "WC-1": 6, "LAV-1": 1, "MS-1": 3, "FD-1": 2 };
    const B = { ...A, "WC-1": 8 };
    const result = plumbing.fixtureUnitBases(ctx, { bases: { A, B }, printed: { A: 18, B: 20 } });
    ctx.report("Fixture units", result);
    ctx.label(result.summary.join(" / "));
  },
});
