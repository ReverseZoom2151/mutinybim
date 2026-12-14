/** Synthetic corridor. These are sample review criteria, not code requirements. */
import { building, defineScript, electrical, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
const point = (x: number, y: number) => ({ x: ft(x - 170), y: ft(y - 100) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place a sample exit sign and review sightlines and direction at two decisions." });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const sign = equipment.place(ctx, { level, id: "sample-exit", type: "builtin:exit-sign-led@1",
      at: point(34, 4), height: ft(8), rotationDeg: 90, mark: "EX-S" });
    electrical.setExitSignArrow(ctx, sign, "right");
    // A straight junction needs an explicit decision flag. The turn is detected automatically.
    const result = electrical.checkExitSignArrows(ctx, {
      paths: [{ id: "corridor", name: "Sample corridor", level,
        polyline: [point(2, 4), { ...point(12, 4), decision: true }, point(30, 4), point(30, 38)] }],
      signs: [sign], reach: ft(8),
      visibility: { eyeHeight: ft(5), maxFacingDeg: 45, minTransmission: 0.8 },
    });
    ctx.report("Decision points", result.decisions);
    ctx.report("Arrows", result.signs);
  },
});
