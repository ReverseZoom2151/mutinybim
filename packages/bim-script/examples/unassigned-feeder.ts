/** Read Showcase HP-1 or create a synthetic feeder on an empty model. */
import { building, defineScript, electrical, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
  parameters: { confirmed: { type: "boolean", label: "Synthetic directory confirms slots 15, 17 and 19", default: false } },
  run(ctx, values) {
    let panelId = "hp-1";
    if (!ctx.model.find(panelId)) {
      ctx.note({ publicNote: "Record the synthetic 60 A feeder while its breaker positions await confirmation." });
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-480@1", at: { x: units.ft(4), y: units.ft(4) }, mark: "HP-1", values: { panel_name: "HP-1" } });
      const disconnect = equipment.place(ctx, { level, type: "builtin:disconnect-fused-60-480@1", at: { x: units.ft(8), y: units.ft(4) }, mark: "SD-60", values: { panel_name: "SD-60" } });
      panelId = panel.id;
      electrical.unassignedCircuit(ctx, {
        linkId: "fdr-pending", sourceId: panelId, members: [{ elementId: disconnect.id }], description: "SD-60", ratingA: 60,
      });
    }
    const pending = electrical.unassignedCircuits(ctx, panelId);
    ctx.report("HP-1 unassigned circuits", pending);
    if (values.confirmed && pending.some((c) => c.linkId === "fdr-pending")) {
      ctx.note({ publicNote: "Assign the synthetic feeder to positions 15, 17 and 19 confirmed in the exercise directory." });
      electrical.circuitPositions(ctx, "fdr-pending", [15, 17, 19]);
    }
  },
});
