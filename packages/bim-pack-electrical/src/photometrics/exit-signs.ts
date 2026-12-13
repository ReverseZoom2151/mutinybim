import { elementsOfKind, findLevelByName, isPlaced, type ElementId, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { EXIT_ARROWS, PHOTOMETRIC_PARAM_KEYS, type ExitArrow } from "./parameters";

/**
 * Exit sign arrows against an egress path (idea #41, first step): at each turn
 * of a path, a sign that faces the people coming along it should point the way
 * the path goes on. The path is a polyline drawn from where people start to
 * the exit; the arrow is the sign's `electrical.exit_arrow` value, read as a
 * person standing in front of the sign reads it.
 *
 * Geometry only, no code values: which signs a code requires and where is not
 * checked here. A sign this can't judge (no arrow recorded, not at a turn,
 * turned away from the path, arrows both ways) is "not_checked" with the
 * reason, never a pass.
 */

export interface ExitSignPath {
  readonly id: string;
  readonly name: string;
  /** The level's id or name. Absent: the path is checked against signs on every level. */
  readonly level?: string;
  /** Plan points, mm, from where people start to the exit. */
  readonly polyline: readonly { readonly x: number; readonly y: number }[];
}

export interface ExitSignArrowOptions {
  readonly paths: readonly ExitSignPath[];
  /** How close to a turn a sign must be to belong to it, mm. Default 3000. */
  readonly reachMm?: number;
  /** Only these signs. Default: every placed lighting fixture whose type names an exit sign, or that has an arrow recorded. */
  readonly signIds?: readonly string[];
}

export type ExitSignArrowStatus = "pass" | "fail" | "not_checked";
export type ExitSignNotCheckedReason = "no_arrow_recorded" | "arrow_unreadable" | "not_at_a_turn" | "faces_away_from_path" | "points_both_ways";

export interface ExitSignArrowRow {
  readonly id: ElementId;
  readonly mark: string;
  readonly status: ExitSignArrowStatus;
  /** What the sign has, from `electrical.exit_arrow`; null when nothing is recorded or it can't be read. */
  readonly arrow: ExitArrow | null;
  /** Which way the path goes on from the turn, as read facing the sign; null when the sign isn't judged. */
  readonly expected: "left" | "right" | "none" | null;
  readonly pathId: string | null;
  readonly reason?: ExitSignNotCheckedReason;
  readonly says: string;
}

export interface ExitSignArrowResult {
  readonly signs: readonly ExitSignArrowRow[];
  readonly checked: number;
  readonly wrongWay: number;
  readonly notChecked: number;
  readonly reachMm: number;
  readonly source: string;
}

/** A path counts as turning where its direction changes by at least this much. */
const TURN_MIN_DEG = 30;
/** A sign faces the people coming along a path when its face is within 60° of facing straight back at them. */
const FACING_COS = Math.cos((60 * Math.PI) / 180);
/** The way on reads as left or right when it is more than 30° off straight ahead. */
const SIDE_SIN = Math.sin((30 * Math.PI) / 180);
const DEFAULT_REACH_MM = 3000;

type V = { readonly x: number; readonly y: number };
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y;
const len = (a: V) => Math.hypot(a.x, a.y);
const unit = (a: V): V | null => {
  const l = len(a);
  return l > 1e-6 ? { x: a.x / l, y: a.y / l } : null;
};

interface Turn {
  readonly path: ExitSignPath;
  readonly at: V;
  readonly inDir: V;
  readonly outDir: V;
}

function turnsOf(path: ExitSignPath): Turn[] {
  const pts = path.polyline;
  const out: Turn[] = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const inDir = unit(sub(pts[i]!, pts[i - 1]!));
    const outDir = unit(sub(pts[i + 1]!, pts[i]!));
    if (!inDir || !outDir) continue;
    const deg = (Math.acos(Math.max(-1, Math.min(1, dot(inDir, outDir)))) * 180) / Math.PI;
    if (deg >= TURN_MIN_DEG) out.push({ path, at: pts[i]!, inDir, outDir });
  }
  return out;
}

function isExitSign(model: ModelState, part: PartInstance): boolean {
  if (part.values[PHOTOMETRIC_PARAM_KEYS.exitArrow] !== undefined) return true;
  const t = model.elements[part.typeId];
  if (t?.kind !== "part_type" || t.definition.category !== "lighting_fixture") return false;
  return /\bexit\b/i.test(`${t.definition.familyName} ${t.definition.typeName}`);
}

function arrowOf(part: PartInstance): ExitArrow | null | "unreadable" {
  const raw = part.values[PHOTOMETRIC_PARAM_KEYS.exitArrow];
  if (raw === undefined || raw === "") return null;
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (EXIT_ARROWS as readonly string[]).includes(v) ? (v as ExitArrow) : "unreadable";
}

function pathLevelId(model: ModelState, path: ExitSignPath): string | null {
  if (!path.level) return null;
  const direct = model.elements[path.level];
  if (direct?.kind === "level") return direct.id;
  const found = findLevelByName([...elementsOfKind(model.elements, "level")], path.level);
  if (!found) throw new Error(`There is no level "${path.level}" for egress path ${path.name}. Name a level the model has.`);
  return found.id;
}

const words = (a: "left" | "right" | "none" | "both") => (a === "none" ? "no arrow" : a === "both" ? "arrows both ways" : `an arrow to the ${a}`);

/** Check every exit sign near a turn of the given egress paths against the way the path goes on. */
export function exitSignArrowCheck(model: ModelState, options: ExitSignArrowOptions): ExitSignArrowResult {
  const reachMm = options.reachMm ?? DEFAULT_REACH_MM;
  const turnsByLevel = new Map<string | null, Turn[]>();
  for (const path of options.paths) {
    const key = pathLevelId(model, path);
    turnsByLevel.set(key, [...(turnsByLevel.get(key) ?? []), ...turnsOf(path)]);
  }
  const anyLevel = turnsByLevel.get(null) ?? [];
  const pathLevels = new Set([...turnsByLevel.keys()].filter((k): k is string => k !== null));
  const wanted = options.signIds ? new Set(options.signIds) : null;

  const rows: ExitSignArrowRow[] = [];
  for (const part of elementsOfKind(model.elements, "part")) {
    if (wanted ? !wanted.has(part.id) : !isExitSign(model, part)) continue;
    if (!isPlaced(part)) continue;
    if (!wanted && turnsByLevel.get(null) === undefined && !pathLevels.has(part.levelId)) continue;
    const name = part.mark || part.id;
    const arrow = arrowOf(part);
    const base = { id: part.id, mark: part.mark, arrow: arrow === "unreadable" ? null : arrow };

    let turn: Turn | null = null;
    let best = Infinity;
    for (const t of [...anyLevel, ...(turnsByLevel.get(part.levelId) ?? [])]) {
      const d = len(sub(part.position, t.at));
      if (d <= reachMm && d < best) {
        best = d;
        turn = t;
      }
    }
    if (!turn) {
      rows.push({ ...base, status: "not_checked", expected: null, pathId: null, reason: "not_at_a_turn", says: `${name} is not near a turn of the egress paths given, so its arrow was not checked.` });
      continue;
    }
    const where = `at the turn in ${turn.path.name}`;
    const rad = (part.rotationDeg * Math.PI) / 180;
    const face: V = { x: -Math.sin(rad), y: Math.cos(rad) };
    if (-dot(face, turn.inDir) < FACING_COS) {
      rows.push({ ...base, status: "not_checked", expected: null, pathId: turn.path.id, reason: "faces_away_from_path", says: `${name} ${where} does not face the people coming along the path, so they can't read it. Turn it to face them, or check it belongs to another route.` });
      continue;
    }
    const readerLeft: V = { x: face.y, y: -face.x };
    const side = dot(turn.outDir, readerLeft);
    const expected: "left" | "right" | "none" = side > SIDE_SIN ? "left" : side < -SIDE_SIN ? "right" : "none";
    const at = { ...base, expected, pathId: turn.path.id };
    if (arrow === null) {
      rows.push({ ...at, status: "not_checked", reason: "no_arrow_recorded", says: `${name} ${where} has no arrow recorded. The path goes on ${expected === "none" ? "straight ahead" : `to the ${expected}`} as read facing the sign; record its arrow.` });
    } else if (arrow === "unreadable") {
      rows.push({ ...at, status: "not_checked", reason: "arrow_unreadable", says: `${name} ${where} has an arrow value that isn't none, left, right or both. Set it to one of those.` });
    } else if (arrow === "both") {
      rows.push({ ...at, status: "not_checked", reason: "points_both_ways", says: `${name} ${where} has arrows both ways; this path goes on ${expected === "none" ? "straight ahead" : `to the ${expected}`}. Check the other way also leads to an exit.` });
    } else if (arrow === expected) {
      rows.push({ ...at, status: "pass", says: `${name} ${where} has ${words(arrow)}, the way the path goes on.` });
    } else {
      rows.push({ ...at, status: "fail", says: `${name} ${where} has ${words(arrow)}, but the path to the exit goes on ${expected === "none" ? "straight ahead" : `to the ${expected}`} as read facing the sign. Set its arrow to ${expected}.` });
    }
  }
  rows.sort((a, b) => (a.mark || a.id).localeCompare(b.mark || b.id, undefined, { numeric: true }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    signs: rows,
    checked: rows.filter((r) => r.status !== "not_checked").length,
    wrongWay: rows.filter((r) => r.status === "fail").length,
    notChecked: rows.filter((r) => r.status === "not_checked").length,
    reachMm,
    source: "Each sign's electrical.exit_arrow value, read facing the sign (its local +Y side), against the egress paths given, drawn from where people start to the exit.",
  };
}
