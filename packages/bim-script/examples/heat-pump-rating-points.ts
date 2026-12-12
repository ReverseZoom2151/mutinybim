/**
 * Read exact and bracketed heat-pump rating points, never a default COP.
 * The points live on the part type as shared performance curves
 * (`heating_capacity`, `heating_cop`), stored in canonical SI: kelvin, m3/s, W.
 * Set savedPartId to use an existing type and skip creating the sample.
 */
import { building, defineScript, mechanical, parts, units } from "@permitzip/bim-script";

const q = units.of;
const temperature = (v: number) => q("temperature", v, "degC");
const flow = (v: number) => q("flow_liquid", v, "L/s");
const conditions = { sourceLiquidFlow: flow(0.7), loadLiquidFlow: flow(0.9), loadLeavingTemperature: temperature(35) };

// One fixed rating basis (0.7 L/s source, 0.9 L/s load, 35 °C load leaving) and three source temperatures.
const axes = [
  { variable: "source_entering_temperature", unit: "K", values: [273.15, 283.15, 293.15] },
  { variable: "load_leaving_temperature", unit: "K", values: [308.15] },
  { variable: "source_liquid_flow", unit: "m3/s", values: [0.0007] },
  { variable: "load_liquid_flow", unit: "m3/s", values: [0.0009] },
];
const curves = {
  heating_capacity: { kind: "table_lookup_nd" as const, axes, dependentVar: "heating_capacity", dependentUnit: "W", values: [10_000, 14_000, 18_000] },
  heating_cop: { kind: "table_lookup_nd" as const, axes, dependentVar: "cop", dependentUnit: "1", values: [2.4, 3.2, 4] },
};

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
        position: { x: 0, y: 0 }, partType: { ...type, curves,
          typeParams: [...type.typeParams, { name: "rating_source", kind: "text", label: "Rating source" }],
          typeValues: { ...type.typeValues, rating_source: "synthetic-hp-test-r1" },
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
