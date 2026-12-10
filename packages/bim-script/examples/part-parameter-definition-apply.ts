// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const typeId = "demo.portable_box";
const makeDefinition = () => {
  const box = parts.part("Portable box", { type: "Standard", category: "generic" });
  box.instanceParam("setting", { label: "Setting", kind: "number", default: 10 });
  box.box({ length: units.mm(800), width: units.mm(400), height: units.mm(400) });
  return box;
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    // The Showcase G-443 sample is saved already. A fresh model gets the same synthetic type once.
    const exists = ctx.model.ofKind("part_type").some((type) => type.id === typeId);
    if (!exists) {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      ctx.edit({ type: "save_part_types", types: [{ typeId, definition: makeDefinition().build() }] });
      equipment.place(ctx, { level, type: typeId, at: { x: units.mm(0), y: units.mm(0) }, values: { setting: 15 } });
    }
    const next = makeDefinition();
    next.instanceParam("review_tag", { label: "Review tag", kind: "text" });
    next.param("rated_power", { label: "Rated power", value: 2, unit: "kw" });
    const sourceJson = JSON.stringify({ id: typeId, key: typeId, name: "Portable box", revision: 2, definition: next.build() });
    ctx.label("Add selected portable parameter definitions");
    ctx.note({ publicNote: "Add the two reviewed definitions while keeping the placed box and its stored setting." });
    const done = parts.applyParameterDefinitions(ctx, { typeId, sourceJson, names: ["review_tag", "rated_power"] });
    ctx.report("Added parameter definitions", done);
  },
});
