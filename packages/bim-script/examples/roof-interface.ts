/** Inspect one Showcase roof. Preview a plan reservation without modeling any clearance or installation. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["roof-east-flat", "rtu-1", "array-page"], levels: true },
  parameters: {},
  run(ctx) {
    const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
    const source = { underlayId: "array-page", digest: "sha256:" + "1".repeat(64), locator: "Synthetic PV supplier plan" };
    ctx.report("Roof plan and missing structural inputs", building.roofInterface(ctx, {
      roofId: "roof-east-flat", reserve: [{ id: "Example access", purpose: "access", min: at(13, 1), max: at(14, 4) }],
      installations: [
        { id: "RTU-1", identity: { kind: "equipment", partId: "rtu-1" } },
        { id: "Array 1", identity: { kind: "array", outline: [at(12, 2), at(15, 2), at(15, 4), at(12, 4)], source } },
      ],
    }));
  },
});
