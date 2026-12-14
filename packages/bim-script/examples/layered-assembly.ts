// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "element_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Synthetic wall with two layers, first on the local positive Y face. Conductivity only, no thermal mass." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const typeId = "demo.panel";
    const duty = building.assemblyType(ctx, {
      id: typeId, name: "Two-layer panel", kind: "wall",
      materials: [
        { id: "skin", name: "Example facing", thermalConductivityWPerMK: 0.2, source: "Synthetic exercise" },
        { id: "core", name: "Example core", thermalConductivityWPerMK: 0.05, source: "Synthetic exercise" },
      ],
      layers: [
        { materialId: "skin", thickness: units.mm(20), function: "finish" },
        { materialId: "core", thickness: units.mm(100), function: "insulation" },
      ],
    });
    const library = building.projectMaterials(ctx).filter(m => m.typeId === typeId);
    if (library.length !== 2) throw new Error("Missing project material.");
    const walls = building.walls(ctx, { level, points: [220000, 223000].map(x => ({ x: units.mm(x), y: units.mm(220000) })), thickness: units.mm(200), height: units.mm(3000) });
    const wall = walls.element(1);
    building.setType(ctx, wall, typeId);
    const saved = building.inspectAssembly(ctx, wall);
    if (saved.thicknessMm !== duty.totalThicknessMm) throw new Error("The new wall thickness does not match the layers.");
    ctx.report("Panel", { wall, typeId, thicknessMm: saved.thicknessMm, uValueWPerM2K: duty.uValueWPerM2K });
  },
});
