/** @jest-environment node */
import { resolve } from "node:path";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample, runScriptThroughCoreTools } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const source = KIT_EXAMPLE_SOURCES["view-annotations"]!;
const fixture = `
import { defineScript, drafting, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: {}, parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Make three synthetic detail views for an ownership check." });
    for (const name of ["Left", "Right", "Empty"]) {
      const view = drafting.view(ctx, { name, scale: 16, discipline: "mechanical" });
      if (name !== "Empty") drafting.line(ctx, { view, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(100), y: units.mm(0) } });
    }
  },
});`;

it("separates identical lines on two views, an empty view and an unavailable owner without writing", async () => {
  const { model } = await runExample(fixture, { repoRoot });
  const all = Object.values(model.elements);
  const views = all.filter(e => e.kind === "view");
  expect(views).toHaveLength(3);
  const inspect = async (owner: string) => {
    const result = await runScriptThroughCoreTools(model, source, { repoRoot, values: { owner }, apply: false, acceptReports: true });
    expect(result.model.revision).toBe(model.revision);
    expect(result.applied).toBeNull();
    expect(result.preview?.status).toBe("reported");
    return result.preview?.report;
  };
  for (const view of views) {
    const items = all.filter(i => i.kind === "drawing_item" && i.ownerId === view.id).map(i => ({ id: i.id, shape: "line" }));
    expect(items).toHaveLength(view.name === "Empty" ? 0 : 1);
    expect(await inspect(view.id)).toEqual([{ label: "Annotations", value: { status: "listed", ownerId: view.id, kind: "view", count: items.length, items } }]);
  }
  expect(await inspect("missing")).toEqual([{ label: "Annotations", value: { status: "owner_unavailable", ownerId: "missing" } }]);
}, 90000);
