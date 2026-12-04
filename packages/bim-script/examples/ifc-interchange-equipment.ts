/** Synthetic placed equipment, not catalogue data or equipment selection. */
import { building, defineScript, parts, routes, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["part_type", "part", "mep_system", "run_segment", "run_fitting"] },
  run(ctx) {
    ctx.note({ publicNote: "Synthetic proof of two mounted equipment joints and assigned air service in IFC4. No equipment rating is inferred." });
    const deck = building.level(ctx, { id: "b08-equip-deck", name: "Synthetic equipment deck", elevation: mm(3200) });
    const upper = building.level(ctx, { id: "b08-equip-mezzanine", name: "Synthetic equipment mezzanine", elevation: mm(4500) });
    function fixture(typeId: string, category: "mechanical_equipment" | "air_terminal", rect: boolean, flowDirection: "in" | "out") {
      const fixture = parts.part("Synthetic mounted equipment", { type: typeId, category });
      fixture.box({ length: mm(300), width: mm(400), height: mm(300) });
      const base = { id: "face", label: "Supply opening", domain: "duct", systemKind: "supply_air", facing: "bottom" } as const;
      if (rect) fixture.connectorAt({ ...base, at: [mm(20), mm(30), mm(0)], shape: "rect", width: mm(100), height: mm(50) });
      else fixture.connectorAt({ ...base, at: [mm(20), mm(30), mm(0)], shape: "round", diameter: mm(100) });
      const def = fixture.build();
      return { typeId, definition: { ...def, connectors: def.connectors.map((c) => ({
        ...c, flowDirection, ...(rect ? { widthAxis: [1, 0, 0] as [number, number, number] } : {}),
      })) } };
    }
    ctx.edit({ type: "save_part_types", label: "Synthetic typed air equipment", types: [
      fixture("b08.air-source", "mechanical_equipment", true, "out"),
      fixture("b08.rect-terminal", "air_terminal", true, "in"),
      fixture("b08.round-source", "mechanical_equipment", false, "out"),
      fixture("b08.round-terminal", "air_terminal", false, "in"),
    ] });
    function placed(partId: string, typeId: string, mark: string, levelId: string, x: number, y: number, offsetMm: number, rotationDeg: number) {
      ctx.edit({ type: "place_part", partId, typeId, levelId, position: { x, y }, offsetMm, rotationDeg, mount: "on_side", mark });
      return { kind: "part" as const, partId, connectorId: "face" };
    }
    const source = placed("b08-equip-source", "b08.air-source", "SYN-RTU1", deck, 1000, 1000, 1600, 0);
    const terminal = placed("b08-equip-terminal", "b08.rect-terminal", "SYN-AT1", deck, 5000, 1060, 1600, 180);
    routes.along(ctx, {
      id: "b08-equip-duct", level: deck, domain: "duct", size: routes.rect(mm(100), mm(50)),
      from: source, to: terminal, points: [{ x: mm(3000), y: mm(1030) }],
      system: { id: "b08-air-equipment", name: "Synthetic assigned supply air", kind: "supply_air" },
    });

    const roundSource = placed("b08-equip-round-source", "b08.round-source", "SYN-RTU2", deck, 8000, 2000, 1600, 0);
    const roundTerminal = placed("b08-equip-round-terminal", "b08.round-terminal", "SYN-AT2", upper, 8000, 2060, 300, 180);
    ctx.edit({ type: "join_parts", a: { elementId: roundSource.partId, port: "face" }, b: { elementId: roundTerminal.partId, port: "face" } });
    ctx.label("Build native connected equipment for independent IFC4 readback");
  },
});
