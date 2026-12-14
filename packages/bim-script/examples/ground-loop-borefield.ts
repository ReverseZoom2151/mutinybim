/**
 * A two-bore ground loop with a glycol fluid, checked two ways: the loop's
 * head loss against the pump's allowable head, and the bores against a pile and a storm tank.
 *
 * The bores are 120 m deep and 6 m apart, their tops 1 m below the level
 * where the header runs. One concrete pile sits 150 mm off the second bore.
 * The glycol's density and viscosity are values the designer sets, with
 * where they came from: replace them with the fluid maker's data for the
 * mix and temperature you design to. Have a licensed engineer review them.
 *
 * Set clear to true to move the sample obstacles away from the bores.
 * Run with `bim_run_script` or `npm run example -- ground-loop-borefield`.
 */
import { building, checks, defineScript, equipment, mechanical, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["column", "part_type", "part"], calc: ["mech.ground_loop_head_loss"] },
  parameters: { clear: { type: "boolean", label: "Move the pile and tank clear of both bores", default: false } },
  run(ctx, { clear }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const fluid = {
      glycol: "propylene_glycol" as const, concentrationPct: 30, temperature: units.of("temperature", 30, "degF"),
      densityKgM3: 1035, viscosityMPaS: 6, source: "set by the designer for this example, replace with the fluid maker's data",
    };
    const field = mechanical.borefield(ctx, {
      fluid, idPrefix: "sample-bore",
      level, name: "GF-S", at: { x: units.m(-40), y: units.m(-40) }, count: 2,
      depth: units.m(120), spacing: units.m(6), top: units.m(-1),
    });
    // A 450 mm concrete pile, 20 m long, its top 1.5 m below the level, 150 mm off the second bore.
    const pile = building.column(ctx, {
      level, at: { x: units.m(clear ? -31 : -33.85), y: units.m(-40) }, width: units.mm(450), depth: units.mm(450),
      baseOffset: units.m(-21.5), height: units.m(20), mark: "P-1",
    });
    const hits = checks.clashes(ctx, { types: ["hard"], ids: [pile] })
      .filter((f) => field.bores.some((b) => f.elementIds.includes(b.id)));
    // A solid envelope checks the first bore against a buried storm tank.
    const tankType = parts.part("Storm detention tank", { type: "Coordination envelope", category: "plumbing_fixture" });
    tankType.box({ length: units.m(3), width: units.m(2), height: units.m(2) });
    const typeId = ctx.id("storm-tank");
    ctx.edit({ type: "save_part_types", label: "Storm tank", types: [{ typeId, definition: tankType.build() }] });
    const tank = equipment.place(ctx, { level, type: typeId, mark: "ST-1", at: { x: units.m(clear ? -44 : -40), y: units.m(-40) }, height: units.m(-4) });
    const tankHits = checks.clashes(ctx, { types: ["hard"], ids: [tank.id] })
      .filter((f) => field.bores.some((b) => f.elementIds.includes(b.id)));
    const loop = mechanical.groundLoopHeadLoss(ctx, {
      fluid,
      flowGpm: 16, bores: field, uBendId: units.in(1.25), roughnessMm: 0.0015,
      header: { length: units.m(20), id: units.in(2) }, allowableHeadFt: 40,
    });
    ctx.report("Borefield", {
      bores: field.bores.map((b) => b.id), depthMm: field.depthMm, spacingMm: field.spacingMm,
      groupId: field.groupId, tankClashes: tankHits.map((f) => f.elementIds),
      pileClashes: hits.map((f) => f.elementIds),
      headLossFt: loop.totalHeadFt, headCheck: loop.check, regime: loop.values["bore_flow_regime"],
    });
    ctx.note({ publicNote: "Two-bore ground loop with a glycol head-loss check and pile and storm tank clash checks. Needs licensed review." });
    ctx.label("Place a two-bore borefield and check it");
  },
});
