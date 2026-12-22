// SPDX-License-Identifier: Apache-2.0
// Read what an apply would really do before it is offered for approval. ctx.consequences() reads the
// staged steps and the working copy, never the label: added, changed and deleted elements by family
// (delete, export, sign-off, geometry, property, create), a short before → after sample, and flags for
// deletes, file exports and bulk changes. The preview's `consequences` and the person's approval show
// the same summary. Run it once to draw two sample walls; run it again with rework to move the first
// wall and delete the second, and read the delete flag before you ask for approval.
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall"] },
  parameters: { rework: { type: "boolean", label: "Move the first sample wall north 2 ft and delete the second", default: false } },
  run(ctx, { rework }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // The two sample walls, found by where they start on Level 1.
    const mm = (ft: number) => units.in_(units.ft(ft), "mm");
    const walls = ctx.model.ofKind("wall") as unknown as { id: string; start: { x: number; y: number }; partition?: { level?: string } }[];
    const startingAt = (yFt: number) => walls.find((w) =>
      w.partition?.level === "Level 1" && Math.abs(w.start.x) < 1 && Math.abs(w.start.y - mm(yFt)) < 1);
    const first = startingAt(0);
    const second = startingAt(10);
    if (rework && first && second) {
      ctx.label("Shift a sample wall and remove its neighbour");
      ctx.note({ publicNote: "Move one sample wall and delete the other, to read the apply's consequences." });
      ctx.edit({ type: "move_elements", ids: [first.id], delta: { x: 0, y: mm(2) } });
      ctx.edit({ type: "delete_elements", ids: [second.id], policy: "disconnect" });
    } else {
      ctx.label("Two sample walls");
      ctx.note({ publicNote: "Draw two sample walls whose apply consequences can be read." });
      for (const yFt of [0, 10]) {
        building.wall(ctx, { level, from: { x: units.ft(0), y: units.ft(yFt) }, to: { x: units.ft(20), y: units.ft(yFt) },
          thickness: units.in(6), height: units.ft(9) });
      }
    }
    const what = ctx.consequences();
    ctx.report("What applying this does", {
      added: what.added, changed: what.changed, deleted: what.deleted,
      deletes: what.deletes, exportsFiles: what.exportsFiles, bulk: what.bulk,
      families: what.groups.map((g) => ({ family: g.family, elements: g.elements, operations: g.operations.map((o) => o.type) })),
      sample: what.groups.flatMap((g) => g.sample.slice(0, 1).map((s) => ({ family: g.family, id: s.id, fields: s.fields ?? [] }))),
    });
  },
});
