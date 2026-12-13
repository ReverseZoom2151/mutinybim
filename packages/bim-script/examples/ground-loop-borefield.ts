/**
 * A two-bore ground loop with a glycol fluid, checked two ways: the loop's
 * head loss against the pump's allowable head, and the bores against a pile.
 *
 * The bores are 120 m deep and 6 m apart, their tops 1 m below the level
 * where the header runs. One concrete pile sits 150 mm off the second bore.
 * The glycol's density and viscosity are values the designer sets, with
 * where they came from: replace them with the fluid maker's data for the
 * mix and temperature you design to. Have a licensed engineer review them.
 *
 * Run with `bim_run_script` or `npm run example -- ground-loop-borefield`.
 */
import { building, checks, defineScript, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["column", "part_type", "part"], calc: ["mech.ground_loop_head_loss"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const field = mechanical.borefield(ctx, {
      level, name: "GF-1", at: { x: units.m(0), y: units.m(0) }, count: 2,
      depth: units.m(120), spacing: units.m(6), top: units.m(-1),
    });
    // A 450 mm concrete pile, 20 m long, its top 1.5 m below the level, 150 mm off the second bore.
    const pile = building.column(ctx, {
      level, at: { x: units.m(6.15), y: units.m(0) }, width: units.mm(450), depth: units.mm(450),
      baseOffset: units.m(-21.5), height: units.m(20), mark: "P-1",
    });
    const hits = checks.clashes(ctx, { types: ["hard"], ids: [pile] })
      .filter((f) => field.bores.some((b) => f.elementIds.includes(b.id)));
    const loop = mechanical.groundLoopHeadLoss(ctx, {
      fluid: {
        glycol: "propylene_glycol", concentrationPct: 30, temperature: units.of("temperature", 30, "degF"),
        densityKgM3: 1035, viscosityMPaS: 6, source: "set by the designer for this example; replace with the fluid maker's data",
      },
      flowGpm: 16, bores: field, uBendId: units.in(1.25), roughnessMm: 0.0015,
      header: { length: units.m(20), id: units.in(2) }, allowableHeadFt: 40,
    });
    ctx.report("Borefield", {
      bores: field.bores.map((b) => b.id), depthMm: field.depthMm, spacingMm: field.spacingMm,
      pileClashes: hits.map((f) => f.elementIds),
      headLossFt: loop.totalHeadFt, headCheck: loop.check, regime: loop.values["bore_flow_regime"],
    });
    ctx.note({ publicNote: "Two-bore ground loop with a glycol head-loss check and a pile clash check. Needs licensed review." });
    ctx.label("Place a two-bore borefield and check it");
  },
});
