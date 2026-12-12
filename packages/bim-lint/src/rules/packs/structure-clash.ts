import { beamDimensions, fineLengthText, hostVoidsOf, lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { growAabb, measurePair, sharedCentre } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";
import { voidBase } from "./coordination";

/**
 * Clash tests that start from structure (opt-in). The built-in clash rules
 * start only from services and equipment, so "no clash" between a beam and a
 * wall has meant "not tested". This rule starts from a beam:
 *
 * - clash-structure: a beam passes right through a wall (its line reaches
 *   both faces) and its solid overlaps the wall's by more than the tolerance,
 *   with no open wall opening its section fits through.
 *
 * A beam that ends inside a wall (a bearing seat or pocket) is not a "through"
 * and is not reported. Columns against walls and structure against structure
 * are not tested yet; `STRUCTURE_PAIRS` says so, so a report can print it.
 *
 * Not in `ALL_RULES`: a caller asks for it (the script kit's
 * `checks.clashReport({ types: ["structure"] })`), so the Coordination panel's
 * default check is unchanged.
 */

export const STRUCTURE_CLASH_RULE_ID = "clash-structure";

const MM_PER_IN = 25.4;

/** The structure-first pairs and whether this rule tests them. */
export const STRUCTURE_PAIRS = [
  { between: "beams and walls", tested: true },
  { between: "columns and walls", tested: false },
  { between: "structure and structure", tested: false },
] as const;

type Wall = Extract<BimElement, { kind: "wall" }>;
type Beam = Extract<BimElement, { kind: "beam" }>;

/**
 * Where a beam's line crosses a wall from face to face: the station along the
 * wall (mm from its start) and the beam's half-extent along the wall there.
 * Null when the beam stops short of either face (it bears on the wall or
 * misses it).
 */
export function beamWallCrossing(model: ModelState, beam: Beam, wall: Wall): { readonly along: number; readonly halfAlong: number } | null {
  const lx = wall.end.x - wall.start.x;
  const ly = wall.end.y - wall.start.y;
  const len = Math.hypot(lx, ly);
  const bx = beam.end.x - beam.start.x;
  const by = beam.end.y - beam.start.y;
  const blen = Math.hypot(bx, by);
  if (len < 1e-6 || blen < 1e-6) return null;
  const u = { x: lx / len, y: ly / len };
  const n = { x: -u.y, y: u.x };
  const da = (beam.start.x - wall.start.x) * n.x + (beam.start.y - wall.start.y) * n.y;
  const db = (beam.end.x - wall.start.x) * n.x + (beam.end.y - wall.start.y) * n.y;
  const half = wall.thickness / 2;
  // Both faces reached (half a millimetre for stored rounding), as a straight run through a wall is read.
  if (Math.min(da, db) > -half + 0.5 || Math.max(da, db) < half - 0.5 || da === db) return null;
  const t = da / (da - db);
  const at = { x: beam.start.x + t * bx, y: beam.start.y + t * by };
  const along = (at.x - wall.start.x) * u.x + (at.y - wall.start.y) * u.y;
  // The beam's plan section on the wall: its width seen across the wall, plus the drift over the wall's thickness.
  const cos = Math.abs((bx * n.x + by * n.y) / blen);
  if (cos < 1e-6) return null;
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
  const halfAlong = beamDimensions(model.elements, beam).widthMm / 2 / cos + half * (sin / cos);
  return { along, halfAlong };
}

/** True when the beam's section at the crossing fits inside one open (unfilled) opening of the wall. */
function throughOpenVoid(model: ModelState, wall: Wall, wallBox: BodyRecord["box"], beamBox: BodyRecord["box"], crossing: { readonly along: number; readonly halfAlong: number }): boolean {
  const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  return hostVoidsOf(model.elements, wall.id).some((v) => {
    if (v.role !== "open" || v.profile.length < 3) return false;
    const base = voidBase(wall, wallBox.min.z, len, v.profile);
    const corners = [
      { x: crossing.along - crossing.halfAlong, y: beamBox.min.z - base },
      { x: crossing.along + crossing.halfAlong, y: beamBox.min.z - base },
      { x: crossing.along + crossing.halfAlong, y: beamBox.max.z - base },
      { x: crossing.along - crossing.halfAlong, y: beamBox.max.z - base },
    ];
    let sign = 0;
    for (const [i, a] of v.profile.entries()) {
      const b = v.profile[(i + 1) % v.profile.length]!;
      for (const p of corners) {
        const side = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        if (Math.abs(side) < 1e-6) continue;
        if (sign && Math.sign(side) !== sign) return false;
        sign = Math.sign(side);
      }
    }
    return sign !== 0;
  });
}

function beamThroughWalls(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam") return;
  const body = ctx.body(el.id);
  if (!body) return;
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const units = unitSystemOf(ctx.model);
  for (const other of ctx.obstaclesNear(growAabb(body.box, 1))) {
    if (!other.elementId || other.key === body.key) continue;
    const wall = ctx.model.elements[other.elementId];
    if (wall?.kind !== "wall") continue;
    if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
    if (ctx.joined(el.id, wall.id)) continue;
    const crossing = beamWallCrossing(ctx.model, el, wall);
    if (!crossing) continue;
    const measure = ctx.measured(body.key, other.key, 1) ?? measurePair(body.pieces(), other.pieces(), 1);
    ctx.remember(body.key, other.key, 1, measure);
    if (measure.kind !== "overlap" || measure.depthMm <= tol) continue;
    if (throughOpenVoid(ctx.model, wall, other.box, body.box, crossing)) continue;
    const a = ctx.name(el.id);
    const b = ctx.name(wall.id);
    const depth = measure.depthMm < MM_PER_IN ? fineLengthText(measure.depthMm, units) : lengthText(measure.depthMm, units);
    const c = sharedCentre(body.box, other.box);
    ctx.emit({
      rule: STRUCTURE_CLASH_RULE_ID,
      severity: "error",
      elementIds: [el.id, wall.id],
      at: { level: ctx.levelNameOf(el), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) },
      message: clip(`${a} passes through ${b} with no opening (${depth} deep)`),
      fix: { tool: "bim_move_elements", hint: clip(`if the beam is meant to pass, add a wall opening there (building.wallOpening); else stop it at the wall or move it`, 120) },
    });
  }
}

/** The structure-first clash rule; opt-in, see the file comment. */
export const STRUCTURE_CLASH_RULE: RuleDef = {
  id: STRUCTURE_CLASH_RULE_ID,
  version: 1,
  pack: "coordination",
  severity: "error",
  title: "A beam passes through a wall with no opening (structure-first, opt-in)",
  scope: "element",
  kinds: ["beam"],
  reads: ["wall", "opening"],
  run: beamThroughWalls,
};
