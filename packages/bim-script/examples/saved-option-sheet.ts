// SPDX-License-Identifier: Apache-2.0
import { branches, defineScript, documents, units } from "@permitzip/bim-script";

const pt = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  // Copy this example with the exact IDs and crop of the saved option under review.
  reads: { levels: true, kinds: ["view", "sheet", "viewport", "slab", "wall", "space"] },
  parameters: {
    modelId: { type: "text", label: "Exact reviewed option branch model ID", default: "", maxLength: 200 },
    level: { type: "text", label: "Level ID", default: "L1", maxLength: 160 },
    floor: { type: "text", label: "Selected floor ID", default: "slab-l1-main", maxLength: 160 },
    versionId: { type: "text", label: "Reviewed saved option version ID", default: "", maxLength: 160 },
    revision: { type: "text", label: "Reviewed native option revision", default: "", maxLength: 16 },
    option: { type: "text", label: "Drawing label for the option", default: "", maxLength: 48 },
    number: { type: "text", label: "New review-sheet number", default: "O-101", maxLength: 16 },
  },
  run(ctx, values) {
    const level = ctx.model.find(values.level);
    const basis = ctx.model.find(values.floor);
    if (!branches.current(ctx) || values.modelId !== ctx.model.modelId || !/^\d+$/.test(values.revision) || Number(values.revision) !== ctx.model.revision || !values.versionId.trim() || !values.option.trim() ||
      level?.kind !== "level" || basis?.kind !== "slab" || basis.placement?.kind !== "area" || basis.placement.levelId !== level.id) {
      ctx.report("Option sheet", { state: "not_staged", reason: "Open the reviewed branch, supply its exact model ID, saved version ID and revision, and read its selected floor." });
      return;
    }
    const label = values.option.trim();
    const baseRevision = ctx.model.revision;
    ctx.label(`Document ${label} with editable native views`);
    const sheetId = documents.sheet(ctx, { number: values.number, name: `${label} - design review` });
    const plan = documents.planView(ctx, { level: level.id, name: `${label} - Plan`, scale: 75,
      crop: { from: pt(0, 0), to: pt(8000, 6000) } });
    const elevation = documents.elevationView(ctx, { level: level.id, name: `${label} - South elevation`,
      from: pt(0, -500), to: pt(8000, -500), depth: units.mm(6500), scale: 75,
      crop: { from: pt(0, -300), to: pt(8000, 4000) } });
    const oblique = documents.view3d(ctx, { name: `${label} - 3D`, lookFrom: "south_east", projection: "orthographic",
      cropView: true, fitRegion: { min: { ...pt(0, 0), z: units.mm(-300) }, max: { ...pt(8000, 6000), z: units.mm(4000) } } });
    const schedule = documents.schedule(ctx, { name: `${label} - Areas`, classes: ["gen.space"], levels: [level.name],
      columns: ["number", "name", "area"] });
    const rows = [[plan, 150, 125], [elevation, 400, 125], [oblique, 150, 350], [schedule, 400, 350]] as const;
    const views = rows.map(([viewId, x, y]) => ({ viewId, viewportId: documents.place(ctx, sheetId, viewId, pt(x, y), viewId === schedule ? undefined : 75) }));
    // The existing advisory Storybook key records provenance without locking the editable sheet.
    const documentationNoteId = ctx.decisions.record({ subject: { kind: "element", id: sheetId }, key: "script.change_note",
      title: "Native option review sheet", value: values.versionId.trim(), status: "draft", decidedBy: "Script",
      inputs: [{ key: "drawing.option_revision", value: baseRevision }],
      reasoning: "Draft documentation for the selected native option. No drawing is issued." });
    ctx.report("Option sheet", { state: "staged", modelId: ctx.model.modelId, baseRevision, sheetId, views, documentationNoteId });
  },
});
