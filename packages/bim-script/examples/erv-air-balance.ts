/**
 * Read the building air balance on Showcase M-301. With no equipment in
 * the model, place one synthetic ERV to demonstrate its two air streams.
 * The net is an airflow difference in CFM. It does not measure pressure.
 * Run with npm run example -- erv-air-balance.
 */
import { building, defineScript, equipment, mechanical, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"], calc: ["mech.pressurization"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.ofKind("part").length === 0) {
      ctx.note({ publicNote: "Place a synthetic energy recovery ventilator for an airflow check." });
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const erv = parts.part("Energy recovery ventilator", { type: "Synthetic ERV", category: "mechanical_equipment" });
      erv.box({ length: units.in(48), width: units.in(40), height: units.in(24) });
      erv.param("outdoor_cfm", { label: "Outdoor airflow", value: 1000, unit: "cfm" });
      erv.param("exhaust_cfm", { label: "Exhaust airflow", value: 1200, unit: "cfm" });
      const type = "example.erv";
      ctx.edit({ type: "save_part_types", label: "Demo ERV", types: [{ typeId: type, definition: erv.build() }] });
      equipment.place(ctx, { level, type, mark: "ERV-1", at: { x: units.ft(4), y: units.ft(4) } });
    }
    const balance = mechanical.airBalance(ctx, { scope: "model" });
    ctx.report("Building airflow", balance.building);
    ctx.report("Zone balances", balance.zones);
    ctx.report("Issues", balance.issues);
  },
});
