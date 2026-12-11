/**
 * Structural load path: a two-beam frame, read back from the script.
 *
 * The script builds two W16x26 beams spanning 20 ft on four W10x33 columns
 * and 5 ft pad footings, under a 14 x 20 ft office floor deck that spans
 * between the beams. Then it reads the Structural add-on's gravity load path
 * with ctx.read("struct.load_path") and reports each beam's end reactions
 * and deflection and each footing's load, the same numbers the beam, column
 * and footing fields show. One service-level case (dead + live + equipment,
 * unfactored): a licensed engineer checks it before anyone relies on it.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- structural-load-path`.
 */
import { defineScript, units, building } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

interface Loads { readonly total: number }
interface LoadPath {
  readonly beams: readonly { readonly id: string; readonly label: string; readonly startReaction: Loads; readonly endReaction: Loads; readonly maxDeflection?: number }[];
  readonly footings: readonly { readonly id: string; readonly label: string; readonly load: Loads }[];
  readonly unsupportedBeamEnds: readonly unknown[];
  readonly problems: readonly string[];
  readonly basis: string;
}

/** Newtons to kips, for the report (the read gives forces in newtons and lengths in metres). */
const kips = (n: number) => Math.round((n / 4448.2216) * 100) / 100;

export default defineScript({
  kind: "layout",
  // The load path reads every level, member, deck, footing (a component) and equipment part.
  reads: { levels: true, kinds: ["level", "beam", "column", "slab", "component", "part"] },
  parameters: {},
  run(ctx) {
    const ground = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const floor = building.level(ctx, { name: "Level 2", elevation: ft(12) });

    // Four columns on pad footings at the corners of a 20 x 14 ft bay.
    for (const [mark, x, y] of [["A1", 0, 0], ["B1", 20, 0], ["A2", 0, 14], ["B2", 20, 14]] as const) {
      building.footing(ctx, { level: ground, at: at(x, y), width: ft(5), thickness: units.in(18), mark: `F-${mark}` });
      building.column(ctx, { level: ground, at: at(x, y), topLevel: floor, section: "W10x33", mark: `C-${mark}` });
    }
    // Two beams on lines 1 and 2, and the floor deck spanning between them (90°: along y).
    const stiffness = units.of("stress", 29000, "ksi");
    building.beam(ctx, { level: floor, from: at(0, 0), to: at(20, 0), section: "W16x26", elasticModulus: stiffness, mark: "B-1" });
    building.beam(ctx, { level: floor, from: at(0, 14), to: at(20, 14), section: "W16x26", elasticModulus: stiffness, mark: "B-2" });
    building.floor(ctx, { level: floor, points: [at(0, 0), at(20, 0), at(20, 14), at(0, 14)], thickness: units.in(6), classId: "struct.floor_deck", spanDirectionDeg: 90, occupancy: "office_space" });

    // The gravity load path of the frame the script just built (its working model).
    const lp = ctx.read<LoadPath>("struct.load_path");
    ctx.report("Beam reactions (kips)", lp.beams.map((b) => ({ beam: b.label, start: kips(b.startReaction.total), end: kips(b.endReaction.total), maxDeflectionIn: b.maxDeflection === undefined ? null : Math.round((b.maxDeflection / 0.0254) * 1000) / 1000 })));
    ctx.report("Footing loads (kips)", lp.footings.map((f) => ({ footing: f.label, total: kips(f.load.total) })));
    ctx.report("Load path notes", { unsupportedBeamEnds: lp.unsupportedBeamEnds.length, problems: lp.problems, basis: lp.basis });

    const reactions = lp.beams.map((b) => kips(b.startReaction.total + b.endReaction.total));
    ctx.label(`two-beam frame: ${lp.beams.length} beams carrying ${reactions.join(" and ")} kips onto ${lp.footings.length} footings, ${lp.unsupportedBeamEnds.length} unsupported ends`);
  },
});
