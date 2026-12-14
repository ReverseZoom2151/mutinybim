import { beamDimensions, fineLengthText, hostVoidsOf, lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { growAabb, measurePair, sharedCentre } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";
import { voidBase } from "./coordination";

/**
 * Clash tests that start from structure (opt-in). The built-in clash rules
 * start only from services and equipment, so "no clash" between a beam and a
 * wall has meant "not tested". Check beams through walls, columns embedded
 * in walls and intersecting beams or columns. Exclude open wall voids,
 * connected members and ordinary beam ends bearing on a support.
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
  { between: "columns and walls", tested: true },
  { between: "structure and structure", tested: true },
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

/** Wall stations spanned by the column box, in the same frame as the opening profile. */
function columnSpan(wall: Wall, box: BodyRecord["box"]) {
  const x = wall.end.x - wall.start.x;
  const y = wall.end.y - wall.start.y;
  const length = Math.hypot(x, y);
  if (!length) return null;
  const centre = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
  const along = ((centre.x - wall.start.x) * x + (centre.y - wall.start.y) * y) / length;
  const halfAlong = (Math.abs(x) * (box.max.x - box.min.x) + Math.abs(y) * (box.max.y - box.min.y)) / (2 * length);
  return { along, halfAlong };
}

/** A beam may terminate at a support. A member running along the other is still a clash. */
function bearsOn(beam: Beam, support: BimElement, box: BodyRecord["box"]): boolean {
  if (support.kind === "beam") {
    const dx = beam.end.x - beam.start.x, dy = beam.end.y - beam.start.y;
    const sx = support.end.x - support.start.x, sy = support.end.y - support.start.y;
    if (Math.abs(dx * sy - dy * sx) < 1e-6) return false;
    const len = Math.hypot(sx, sy);
    return [beam.start, beam.end].some((p) => Math.abs((p.x - support.start.x) * sy - (p.y - support.start.y) * sx) <= 0.5 * len);
  }
  return [beam.start, beam.end].some((p) =>
    p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y);
}

function checkStructure(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam" && el.kind !== "column") return;
  const body = ctx.body(el.id);
  if (!body) return;
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const units = unitSystemOf(ctx.model);
  for (const other of ctx.obstaclesNear(growAabb(body.box, 1))) {
    if (!other.elementId || other.key === body.key) continue;
    const target = ctx.model.elements[other.elementId];
    if (target?.kind !== "wall" && target?.kind !== "beam" && target?.kind !== "column") continue;
    if (target.kind !== "wall" && el.id > target.id) continue;
    if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
    if (ctx.joined(el.id, target.id)) continue;
    if (target.kind === "wall") {
      const crossing = el.kind === "beam" ? beamWallCrossing(ctx.model, el, target) : columnSpan(target, body.box);
      if (!crossing || throughOpenVoid(ctx.model, target, other.box, body.box, crossing)) continue;
    } else if ((el.kind === "beam" && bearsOn(el, target, other.box)) ||
               (target.kind === "beam" && bearsOn(target, el, body.box))) continue;
    const measure = ctx.measured(body.key, other.key, 1) ?? measurePair(body.pieces(), other.pieces(), 1);
    ctx.remember(body.key, other.key, 1, measure);
    if (measure.kind !== "overlap" || measure.depthMm <= tol) continue;
    const a = ctx.name(el.id);
    const b = ctx.name(target.id);
    const through = el.kind === "beam" && target.kind === "wall";
    const depth = measure.depthMm < MM_PER_IN ? fineLengthText(measure.depthMm, units) : lengthText(measure.depthMm, units);
    const c = sharedCentre(body.box, other.box);
    ctx.emit({
      rule: STRUCTURE_CLASH_RULE_ID,
      severity: "error",
      elementIds: [el.id, target.id],
      at: { level: ctx.levelNameOf(el), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) },
      message: clip(through ? `${a} passes through ${b} with no opening (${depth} deep)` : `${a} overlaps ${b} (${depth} deep)`),
      fix: { tool: "bim_move_elements", hint: clip(through ? `if the beam is meant to pass, add a wall opening there (building.wallOpening); else stop it at the wall or move it` : "Review the member positions, support and opening geometry", 120) },
    });
  }
}

/** The structure-first clash rule; opt-in, see the file comment. */
export const STRUCTURE_CLASH_RULE: RuleDef = {
  id: STRUCTURE_CLASH_RULE_ID,
  version: 2,
  pack: "coordination",
  severity: "error",
  title: "Beam and column intersections with walls or structural members (opt-in)",
  scope: "element",
  kinds: ["beam", "column"],
  reads: ["wall", "opening", "beam", "column"],
  run: checkStructure,
};
