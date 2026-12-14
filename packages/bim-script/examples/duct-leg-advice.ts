// SPDX-License-Identifier: Apache-2.0
/** Two deliberately short legs in a default model. Never substitute a fitting automatically. */
import { building, defineScript, scriptRefusalOf, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Check the straight minimum and a duct elbow's reach");
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
    for (const length of [107, 300]) {
      try {
        ctx.edit({
          type: "route_run", idPrefix: "trial-duct-" + length, levelId, domain: "duct",
          system: { id: "trial-air", kind: "supply_air" }, size: { shape: "round", diameter: 400 },
          elevationMm: 3000, points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: length }],
        });
      } catch (err) {
        const refusal = scriptRefusalOf(err);
        if (refusal?.kernel_code !== "min_straight_length") throw err;
        ctx.report("Leg of " + length + " mm", { code: refusal.kernel_code, reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
      throw new Error("This model accepted the trial leg. Use a default Showcase model for this exercise.");
    }
  },
});
