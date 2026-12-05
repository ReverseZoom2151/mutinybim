/** Read modeled pads and reference rows only. Replace these synthetic IDs and pins with saved evidence. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["ftg-1a", "ftg-2a", "anchor-page", "ground-page", "site"], levels: true },
  parameters: {},
  run(ctx) {
    const anchorPage = { underlayId: "anchor-page", digest: "sha256:" + "1".repeat(64), locator: "Anchor layout, table A" };
    const groundPage = { underlayId: "ground-page", digest: "sha256:" + "2".repeat(64), locator: "Synthetic ground schedule, row G-01" };
    ctx.report("Foundation references and missing inputs", building.foundationHandoff(ctx, {
      pads: ["ftg-1a", "ftg-2a"],
      anchors: [
        { id: "A1", padId: "ftg-1a", levelId: "L1", at: { x: units.m(0), y: units.m(0) }, levelOffset: units.mm(25), source: anchorPage },
        { id: "A2", padId: "ftg-2a", levelId: "L1", at: { x: units.m(10), y: units.m(0) }, levelOffset: units.mm(125), source: anchorPage },
      ],
      lines: [{ id: "Line A", fromAnchor: "A1", toAnchor: "A2" }],
      ground: [{ padId: "ftg-1a", station: "G-01", verticalDatum: "Synthetic datum", elevation: units.m(101), source: groundPage }],
    }));
  },
});
