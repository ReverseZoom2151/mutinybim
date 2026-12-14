// SPDX-License-Identifier: Apache-2.0
// Read stored annotations, not automatically generated graphics or sheet overlaps.
// On Showcase the default is the floor plan placed on A-101. Pass sheet-a101
// instead to list the notes on the paper itself.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view", "sheet", "drawing_item"] },
  parameters: { owner: { type: "text", label: "Exact view or sheet ID", default: "view-plan-l1" } },
  run(ctx, values) {
    const ownerId = String(values.owner).trim();
    const owner = ctx.model.find(ownerId);
    if (!owner || (owner.kind !== "view" && owner.kind !== "sheet")) {
      ctx.report("Annotations", { status: "owner_unavailable", ownerId });
      return;
    }
    const items = ctx.model.ofKind("drawing_item")
      .filter(item => item.ownerId === owner.id && !item.deleted)
      .map(item => ({ id: item.id, shape: item.shape }));
    ctx.report("Annotations", { status: "listed", ownerId, kind: owner.kind, count: items.length, items });
  },
});
