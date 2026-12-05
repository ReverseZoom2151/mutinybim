// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

/** Run once to seed a saved review fixture. Compare it in a separate, read-only run. */
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "sheet", "drawing_item", "determination", "mep_system", "run_segment", "run_fitting"], ids: ["alternatives-unavailable"] },
  parameters: {
    compare: { type: "boolean", label: "Compare saved fixture without changes", default: false },
    model_id: { type: "text", label: "Exact saved model ID", default: "profile-route-alternatives" },
    revision: { type: "number", label: "Exact saved revision", default: 0 },
    missing_obstacle: { type: "boolean", label: "Include an unavailable obstruction", default: false },
  },
  run(ctx, values) {
    const mm = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const existing = ctx.model.levels()[0];
    if (values.compare) {
      if (!existing) throw new Error("Save the synthetic wall fixture before comparing routes.");
      ctx.report("Route alternatives", routes.comparePreview(ctx, {
        base: { modelId: values.model_id, revision: values.revision }, level: existing.id,
        system: { id: "review-busway", kind: "electrical.busway_path", name: "Synthetic busway envelope" },
        size: routes.rect(units.mm(200), units.mm(120)), elevation: units.mm(2800),
        start: mm(0, 0), end: mm(10000, 0), minimumClearance: units.mm(300),
        obstacles: ["alternatives-wall-1", ...(values.missing_obstacle ? ["alternatives-unavailable"] : [])],
        choices: [
          { id: "direct", label: "Direct", via: [] },
          { id: "detour", label: "North detour", via: [mm(0, 2000), mm(10000, 2000)] },
          { id: "too-close", label: "Shallow detour", via: [mm(0, 900), mm(10000, 900)] },
          { id: "diagonal", label: "Unsupported bend", via: [mm(1000, 1000), mm(9000, 1000)] },
        ],
      }));
      return;
    }

    ctx.label("Set up a synthetic route alternatives review");
    ctx.note({ publicNote: "This creates one synthetic obstruction and a review sheet. It creates no route candidates." });
    const level = existing?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    building.wall(ctx, { id: "alternatives-wall", level, from: mm(5000, -700), to: mm(5000, 700),
      height: units.mm(4300), thickness: units.mm(200) });
    const sheet = documents.sheet(ctx, { number: "M-153", name: "ROUTE ALTERNATIVES — SYNTHETIC", discipline: "electrical" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("route-review"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC ROUTE ALTERNATIVES", bold: true }] },
        { runs: [{ text: "Save this fixture, then run with Compare enabled and the exact saved model ID and revision." }] },
        { runs: [{ text: "The direct route is blocked, and the shallow detour misses the minimum gap. An unavailable obstacle never counts as clear." }] },
      ],
    });
  },
});
