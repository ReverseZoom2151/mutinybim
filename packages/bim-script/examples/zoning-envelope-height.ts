/**
 * Zoning envelope height on the Showcase's massing Lot M-1: the buildable
 * footprint its setbacks leave, extruded to a 75 ft height cap, and two of
 * the C-121 massing options checked against that cap. The cap is measured
 * from the top of each option's lowest floor, stated in the control, the way
 * civil.massingFit measures it. The bar tops out inside the cap; the podium
 * and tower is 12 ft over, and the read names the slabs above the cap. All
 * zoning figures are made up. Reads only; writes nothing.
 *
 * Run: npm run example -- zoning-envelope-height --showcase
 */
import { defineScript, civil, units, type CivilZoningEnvelopeSpec } from "@permitzip/bim-script";

const table = "Synthetic zoning table for the Showcase massing lot (made-up figures)";
const round = (m: Parameters<typeof units.in_>[0] | null, unit: "ft" | "ft3") => (m === null ? null : Math.round(units.in_(m, unit)));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Lot M-1's zoning envelope with its height cap, and two massing options against it");
    const spec: CivilZoningEnvelopeSpec = {
      display: "imperial",
      // The south edge is the front, then the east side, the north rear and the west side.
      edges: ["front", "side", "rear", "side"],
      setbacks: {
        front: { value: units.ft(15), source: table + ", front yard", verified: true },
        side: { value: units.ft(10), source: table + ", side yard", verified: true },
        rear: { value: units.ft(20), source: table + ", rear yard", verified: true },
      },
      height: { value: units.ft(75), source: table + ", maximum height", verified: true, measuredFrom: "lowestFloor" },
    };
    for (const [label, group] of [["Option A: bar", "massing-opt-bar"], ["Option C: podium and tower", "massing-opt-tower"]] as const) {
      const env = civil.zoningEnvelope(ctx, "massing-lot", { ...spec, massing: group });
      ctx.report(label, {
        state: env.state,
        footprintSf: env.footprintArea === null ? null : Math.round(units.in_(env.footprintArea, "ft2")),
        drawn: env.drawn?.fit ?? null,
        solid: env.solid && { baseFt: round(env.solid.base, "ft"), topFt: round(env.solid.top, "ft"), volumeCf: round(env.solid.volume, "ft3") },
        massing: env.massing && { result: env.massing.result, heightFt: round(env.massing.height, "ft"), overFt: round(env.massing.over, "ft"), above: env.massing.aboveIds.length, message: env.massing.message },
        reasons: env.reasons,
      });
      // Without the Showcase's massing lot there is nothing to read: the read says so.
      if (env.state === "blocked") return;
    }
  },
});
