// SPDX-License-Identifier: Apache-2.0
// A side grille on a rectangular duct, with no intermediate branch duct.
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const system = { id: ctx.id("demo-grille-air"), kind: "supply_air" as const, name: "Grille exercise" };
    const mm = units.mm;
    const at = (x: number, y: number) => ({ x: mm(200000 + x), y: mm(200000 + y) });
    const duct = routes.along(ctx, { level, domain: "duct", system, height: mm(3000), size: routes.rect(mm(600), mm(400)), points: [at(0, 0), at(4000, 0)] });
    const grille = parts.part("Side grille", { type: "Example", category: "air_terminal" });
    grille.box({ length: mm(350), width: mm(50), height: mm(250) });
    grille.connectorAt({ id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", role: "load", shape: "rect",
      width: mm(300), height: mm(200), at: [mm(0), mm(-25), mm(125)], facing: "right", flow: 150 });
    ctx.edit({ type: "save_part_types", label: "Side grille", types: [{ typeId: "example.side.grille", definition: grille.build() }] });
    const part = equipment.place(ctx, { level, type: "example.side.grille", at: at(2000, 325), height: mm(2875), mark: "SG-1" });
    const trunk = duct.segment(1);
    const mount = routes.mountTerminal(ctx, { level, system, trunk, at: at(2000, 0), size: routes.rect(mm(300), mm(200)), part: part.id, connector: "neck" });
    ctx.report("Flush grille", { trunk, mount, grille: part.id });
    ctx.note({ publicNote: "The grille connects directly to the side of the exercise duct." });
    ctx.label("Mount a grille directly on the duct");
  },
});
