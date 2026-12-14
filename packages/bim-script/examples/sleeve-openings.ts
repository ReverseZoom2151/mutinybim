import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "part_type", "part", "run_segment", "beam", "column"] },
  parameters: {},
  run(ctx) {
    const p = (x: number, y: number) => ({ x: units.ft(300 + x), y: units.ft(y) });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = building.wall(ctx, { level, from: p(0,0), to: p(10,0), thickness: units.in(8), height: units.ft(10) });
    const floor = building.floor(ctx, { level, points: [p(0,0), p(10,0), p(10,10), p(0,10)], thickness: units.in(8) });
    building.wallOpening(ctx, { wall, along: units.ft(4), sill: units.ft(3), diameter: units.in(6), mark: "SL-01" });
    building.floorOpening(ctx, { floor, center: p(3,4), diameter: units.in(4) });
    building.floorOpening(ctx, { floor, center: p(7,4), width: units.in(8), depth: units.in(6) });
    const sleeve = parts.part("Through-wall sleeve", { type: "5 inch OD", category: "generic" });
    sleeve.cylinder({ axis: "y", diameter: units.in(5), length: units.in(10) }, { z: units.mm(0) });
    sleeve.cylinder({ axis: "y", diameter: units.in(4.5), length: units.in(11) }, { z: units.mm(0), cut: true });
    const type = "example.wall_sleeve";
    ctx.edit({ type: "save_part_types", label: "Define hollow wall sleeve", types: [{ typeId: type, definition: sleeve.build() }] });
    equipment.place(ctx, { level, type, at: p(4, 0), height: units.in(39), mark: "SL-01A" });
    ctx.edit({
      type: "route_run", idPrefix: ctx.id("crossing"), levelId: level, domain: "pipe",
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 991,
      system: { id: ctx.id("water"), kind: "domestic_cold_water", name: "Sleeve demo water" },
      points: [{ x: 92659, y: -450 }, { x: 92659, y: 450 }],
    });
    // A beam through the same wall needs its own opening; the structure check is opt-in and says what it tested.
    building.wallOpening(ctx, { wall, along: units.ft(8), sill: units.ft(7.75), width: units.in(12), height: units.in(18), mark: "BO-01" });
    const beam = building.beam(ctx, { level, from: p(8, -2), to: p(8, 2), width: units.in(8), depth: units.in(12), baseOffset: units.ft(9), mark: "B-01" });
    const structure = checks.clashReport(ctx, { types: ["structure"], ids: [beam], detail: "summary" });
    if (structure.total > 0) throw new Error(`The beam should pass through BO-01: ${JSON.stringify(structure.structure)}`);
    ctx.report("Structure-first check", structure.structure);
    ctx.report("Sleeve hosts", { wall, floor });
    ctx.note({ publicNote: "Coordinate the service openings in the demonstration wall and slab." });
    ctx.label("Cut a wall opening and two floor openings");
  },
});
