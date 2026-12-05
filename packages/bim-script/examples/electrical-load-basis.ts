/**
 * Read-only consumer handoff. Run on the Showcase to read its R-04 receptacle.
 * The sample source page is deliberately absent. It is not a service calculation.
 */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["rec-110", "example-load-page"], partTypes: ["builtin:duplex-receptacle@1"] },
  parameters: {},
  run(ctx) {
    const sheet = { underlayId: "example-load-page", digest: "sha256:" + "1".repeat(64), locator: "Consumer schedule, row P-01" };
    const report = electrical.loadBasis(ctx, {
      consumers: [
        { id: "R-04", label: "Showcase wall receptacle", native: { partId: "rec-110", connectorId: "power" } },
        { id: "P-01", label: "Schematic pump", declared: { source: sheet, facts: {
          connectedW: units.of("power_real", 2, "kW"), connectedVa: units.of("power_apparent", 2.5, "kVA"),
          frequency: units.of("frequency", 60, "Hz"), phase: "three_phase", inrush: units.of("current", 18, "A"),
        } } },
        { id: "FUTURE", label: "Future process line", exclusion: "Outside the current handoff" },
      ],
      onsiteSources: [{ label: "Proposed battery, separate design" }],
    });
    ctx.report("Electrical basis and missing inputs", report);
  },
});
