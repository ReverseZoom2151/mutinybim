// SPDX-License-Identifier: Apache-2.0
/** A synthetic change candidate, never an approved issue or a substituted original. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "sheet", "view", "viewport"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "revision-issue-level", name: "Synthetic drawing issue", elevation: units.m(0) });
    building.wall(ctx, { id: "revision-issue-wall", level, from: { x: units.m(0.2), y: units.m(0) },
      to: { x: units.m(1), y: units.m(0) }, thickness: units.mm(120) });
    const sheet = documents.sheet(ctx, { number: "G-211", name: "Changed sheet issue review", discipline: "general" });
    const view = documents.planView(ctx, { level, name: "Synthetic affected plan", scale: 48, discipline: "architecture" });
    ctx.edit({ type: "set_view_properties", viewId: view, props: { linkedElementIds: ["revision-issue-wall-1"] } });
    documents.place(ctx, sheet, view, { x: units.mm(250), y: units.mm(250) });
    ctx.report("Review the linked sheet and exact native target versions", documents.reviewRevisionIssue(ctx, {
      demo: { levelId: level, elementId: "revision-issue-wall-1" },
    }));
    ctx.note({ publicNote: "Draft a synthetic changed sheet with an authored native reference. No file was issued." });
    ctx.label("Review which synthetic drawing sheets need a decision");
  },
});
