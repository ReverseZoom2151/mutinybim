/**
 * Read exact and bracketed heat-pump rating points, never a default COP.
 * Set savedPartId to use an existing type and skip creating the sample.
 */
import { building, defineScript, mechanical, parts, units } from "@permitzip/bim-script";

const q = units.of;
const temperature = (v: number) => q("temperature", v, "degC");
const flow = (v: number) => q("flow_liquid", v, "L/s");
const conditions = { sourceLiquidFlow: flow(0.7), loadLiquidFlow: flow(0.9), loadLeavingTemperature: temperature(35) };
const points = [[0, 10, 2.4], [10, 14, 3.2], [20, 18, 4]].map(([c, kw, cop]) => ({
  sourceEnteringTemperature: temperature(c!), heatingCapacity: q("thermal_power", kw!, "kW"), cop: q("ratio", cop!, "1"),
}));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"], calc: ["mech.heat_pump_heating_point"] },
  parameters: {},
  run(ctx) {
    const savedPartId = "";
    const partId = savedPartId || "example-heat-pump-rating";
    if (!savedPartId) {
      const level = building.level(ctx, { id: "example-heat-pump-datum", name: "Synthetic rating datum", elevation: units.m(50) });
      const cabinet = parts.part("Synthetic heat pump", { type: "Heating chart trial", category: "mechanical_equipment" });
      cabinet.box({ length: units.mm(800), width: units.mm(700), height: units.mm(900) });
      const type = cabinet.build();
      ctx.edit({ type: "place_part", partId, typeId: "example-heat-pump-rating-type", levelId: level,
        position: { x: 0, y: 0 }, partType: { ...type,
          typeParams: [{ name: "heat_pump_heating_points", kind: "text", label: "Authored heating rating points", maxLength: 10_000 }],
          typeValues: { heat_pump_heating_points: JSON.stringify({ model: "water-to-water-full-load-heating-v1", sourceRef: "synthetic-hp-test-r1", conditions, points }) },
        } });
      if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
        ctx.note({ publicNote: "Added a synthetic heat pump to show how exact and bracketed authored rating points are used." });
      }
    }
    for (const c of [5, 15, 25]) {
      const r = mechanical.heatPumpHeatingPoint(ctx, { partId, ...conditions, sourceEnteringTemperature: temperature(c) });
      ctx.report(`Heat pump at ${c} °C entering water`, r.ok ? { values: r.run.values, rating: r.run.detail, issues: r.run.issues } : r);
    }
    ctx.label("Check full-load heating against authored equipment rating points");
  },
});
