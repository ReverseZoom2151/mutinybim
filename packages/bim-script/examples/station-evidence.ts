/** Read Showcase A-101 or build the Station 0 example on a fresh model. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "architecture.stair"] },
  parameters: {},
  run(ctx) {
    let wall = "w-l1-s-west";
    let stair = "stair-main";
    if (!ctx.model.find(wall) && !ctx.model.find(stair)) {
      ctx.note({ publicNote: "Station 0 exercise with an inferred wall height and a placeholder U-stair." });
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const topLevel = ctx.model.levels()[1]?.id ?? building.level(ctx, { name: "Level 2", elevation: units.mm(3600) });
      wall = building.wall(ctx, { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(6000), y: units.mm(0) },
        thickness: units.mm(150), height: units.mm(3200) });
      stair = building.stair(ctx, { level, topLevel, form: "u_shape", width: units.mm(1100), risers: 22,
        from: { x: units.mm(500), y: units.mm(2000) }, to: { x: units.mm(3500), y: units.mm(2000) } });
      building.recordEvidence(ctx, { elementId: wall, key: "position",
        basis: { maturity: "observed", source: { kind: "old_drawings", ref: "Station 0 plan geometry" }, flags: { laidOut: true } } });
      building.recordEvidence(ctx, { elementId: wall, key: "height",
        basis: { maturity: "inferred", source: { kind: "person", ref: "Station 0 section estimate" }, flags: { byEye: true } } });
      building.recordEvidence(ctx, { elementId: stair,
        basis: { maturity: "assumed", source: { kind: "person", ref: "Station 0 placeholder U-stair" }, flags: { standIn: true } } });
    }
    const wallReview = building.evidenceResult(ctx, [{ elementId: wall, key: "position" }, { elementId: wall, key: "height" }],
      ([position, height]) => ({ position, heightMm: height }));
    ctx.report("Station 0 wall", wallReview);
    const flight = building.evidenceResult(ctx, [{ elementId: stair, key: "widthMm" }], ([width]) => {
      if (typeof width !== "number") throw new Error("The stair needs a model width.");
      return units.mm(width);
    });
    // This is the modelled flight width only. Clearance deductions and code capacity are outside this review.
    const exit = building.evidenceResult(ctx, [flight], ([width]) => ({ modelledWidth: width }));
    ctx.report("Exit width", exit);
  },
});
