// SPDX-License-Identifier: Apache-2.0
import {
  connectionPartName, elementsOfKind, hostVoidsOf, isLiveElement, serviceLinkName, sizeLabel, systemKindLabel,
  type BimElement, type ModelState, type ServiceLink, type Vec2,
} from "@permitzip/bim-kernel";
import { boxConvex, distance, elementShape, elementName, loftConvex, wallHeightsAt, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { Point3Spec } from "./kit-documents";
import { knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking } from "./working";

type Elements = ModelState["elements"];

/** A stretch of a wall's face: along it from its start, and up from its base. */
export interface ServicesInRegion {
  readonly from: Measure;
  readonly to: Measure;
  readonly bottom: Measure;
  readonly top: Measure;
}

/** Which zone `checks.servicesIn` looks in, and how far past it a body still counts. */
export type ServicesInSpec =
  | {
      /** A wall: through its thickness, over `region` (default: the whole wall). */
      readonly wall: string;
      /** The face depths are measured from: `"left"` (default) or `"right"` of the wall's start-to-end line. */
      readonly face?: "left" | "right";
      readonly region?: ServicesInRegion;
      /** Also look this far past the wall's far face (default 0). */
      readonly behind?: Measure;
      readonly margin?: Measure;
    }
  | {
      /** A wall opening, saved or planned in the same script: the hole it cuts through its wall. */
      readonly opening: string;
      readonly face?: "left" | "right";
      readonly margin?: Measure;
    }
  | {
      /** A box in model coordinates; z is the elevation. */
      readonly box: { readonly min: Point3Spec; readonly max: Point3Spec };
      readonly margin?: Measure;
    };

/** The panel circuit or feeder an electrical item is on. Model data only: it never says the circuit is off. */
export interface ServiceCircuit {
  readonly linkId: string;
  /** How drawings name it ("LP-1-3,5"). */
  readonly circuit: string;
  readonly panel: string;
  readonly panelId: string;
  readonly positions: readonly number[];
}

export interface ServiceInZone {
  readonly id: string;
  /** The record kind: `run_segment`, `run_fitting`, `part`, or an add-on's kind. */
  readonly element: string;
  /** `pipe`, `duct`, `conduit` or `profile` (cable tray, busway) for runs; a part's category (`electrical_device`, `plumbing_fixture`). */
  readonly kind: string;
  readonly name: string;
  readonly system: string | null;
  readonly systemId: string | null;
  /** What it carries, in words: its system's kind ("Domestic cold water", "Supply air", "Power"). */
  readonly carries: string | null;
  readonly size: string | null;
  /** From the chosen face into the wall to the nearest part of its body in the zone; 0 when it reaches the face. Null for a box zone. */
  readonly depthFromFace: Measure | null;
  /** 0 when the body passes through the zone; else how far outside it is (within the margin). */
  readonly gap: Measure;
  readonly circuits: readonly ServiceCircuit[];
}

export interface ServicesInResult {
  readonly zone: {
    readonly kind: "wall" | "opening" | "box";
    readonly wallId: string | null;
    readonly openingId: string | null;
    readonly face: "left" | "right" | null;
    /** The zone's extent in model coordinates, before the margin. */
    readonly min: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
    readonly max: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  };
  readonly margin: Measure;
  /** Nearest to the face first, then by id. */
  readonly items: readonly ServiceInZone[];
  /** Service elements near the zone whose body could not be built, so they could not be checked. */
  readonly notChecked: readonly { readonly id: string; readonly element: string; readonly reason: string }[];
  readonly note: string;
}

const WALL_KEYS = knownOptionKeys<Extract<ServicesInSpec, { wall: string }>>({ wall: true, face: true, region: true, behind: true, margin: true });
const OPENING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { opening: string }>>({ opening: true, face: true, margin: true });
const BOX_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>>({ box: true, margin: true });
const REGION_KEYS = knownOptionKeys<ServicesInRegion>({ from: true, to: true, bottom: true, top: true });
const DEFAULT_MARGIN_MM = 25.4;
const NOTE = "Read from the model only. Confirm on site before cutting or coring. A circuit listed here may be live; this read never says one is off. Linked models are not read.";

function fail(message: string): never {
  throw new ScriptBuildError(`checks.servicesIn: ${message}`);
}

function lengthMm(m: Measure | undefined, what: string): number {
  if (m?.kind !== "length" || !Number.isFinite(m.value)) fail(`give ${what} as a length (units.ft, units.mm).`);
  return measureIn(m, "mm");
}

function unknownKeys(spec: object, allowed: ReadonlySet<string>, words: string): void {
  const extra = Object.keys(spec).filter((k) => !allowed.has(k));
  if (extra.length) fail(`unknown option ${extra.join(", ")}. ${words}`);
}

interface Zone {
  readonly kind: "wall" | "opening" | "box";
  readonly wallId: string | null;
  readonly openingId: string | null;
  readonly face: "left" | "right" | null;
  readonly convex: Convex;
  readonly box: Aabb;
  /** Distance behind the face, for a point (wall zones only). */
  readonly depth: ((p: P3) => number) | null;
}

function saved(elements: Elements, id: unknown): BimElement | undefined {
  if (typeof id !== "string" || !Object.hasOwn(elements, id)) return undefined;
  const el = elements[id];
  return el && isLiveElement(el) ? el : undefined;
}

function levelLookup(elements: Elements): (name: string) => number | null {
  const byName = new Map<string, number>();
  for (const level of elementsOfKind(elements, "level")) if (!byName.has(level.name)) byName.set(level.name, level.elevationMm);
  return (name) => byName.get(name) ?? null;
}

function aabbOf(points: readonly P3[]): Aabb {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); max.z = Math.max(max.z, p.z);
  }
  return { min, max };
}

/**
 * A box through a wall: `along` from its start, `up` above its base, and across from the chosen face
 * (left of the start-to-end line is +). `behind` reaches past the far face.
 */
function wallZone(elements: Elements, levels: (name: string) => number | null, wall: Extract<BimElement, { kind: "wall" }>, face: "left" | "right",
  along: readonly [number, number] | null, up: readonly [number, number] | null, behindMm: number, openingId: string | null): Zone {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 1)) fail(`wall ${wall.id} has no length.`);
  const shape = elementShape(elements, wall, levels);
  if (!shape) fail(`wall ${wall.id} has no body to read.`);
  const u = { x: dx / length, y: dy / length };
  const left = { x: -u.y, y: u.x };
  const side = face === "left" ? 1 : -1;
  const half = wall.thickness / 2;
  const [a0, a1] = along ?? [0, length];
  if (!(a1 > a0)) fail("region.to must be past region.from.");
  const heights = wallHeightsAt(wall, shape, (a0 + a1) / 2);
  const [z0, z1] = up ? [heights.baseMm + up[0], heights.baseMm + up[1]] : [heights.baseMm, heights.topMm];
  if (!(z1 > z0)) fail("region.top must be above region.bottom.");
  // Across, in left-normal coordinates: the face at side·half, the far face at -side·half, plus `behind`.
  const faceAt = side * half;
  const farAt = -side * (half + behindMm);
  const [c0, c1] = faceAt < farAt ? [faceAt, farAt] : [farAt, faceAt];
  const corner = (s: number, c: number, z: number): P3 => ({
    x: wall.start.x + u.x * s + left.x * c, y: wall.start.y + u.y * s + left.y * c, z,
  });
  const ring = (z: number): P3[] => [corner(a0, c0, z), corner(a1, c0, z), corner(a1, c1, z), corner(a0, c1, z)];
  const r0 = ring(z0), r1 = ring(z1);
  const across = (p: P3) => (p.x - wall.start.x) * left.x + (p.y - wall.start.y) * left.y;
  return {
    kind: openingId ? "opening" : "wall", wallId: wall.id, openingId, face,
    convex: loftConvex(r0, r1), box: aabbOf([...r0, ...r1]),
    depth: (p) => Math.max(0, side * (faceAt - across(p))),
  };
}

function zoneOf(elements: Elements, levels: (name: string) => number | null, spec: ServicesInSpec): Zone {
  if (!spec || typeof spec !== "object") fail("give a wall, an opening or a box.");
  const named = ["wall", "opening", "box"].filter((k) => k in spec);
  if (named.length !== 1) fail("give exactly one of wall, opening or box.");
  if ("box" in spec) {
    unknownKeys(spec, BOX_KEYS, "A box zone takes box and margin.");
    const point = (p: Point3Spec | undefined, what: string): P3 => ({
      x: lengthMm(p?.x, `box.${what}.x`), y: lengthMm(p?.y, `box.${what}.y`), z: lengthMm(p?.z, `box.${what}.z`),
    });
    const lo = point(spec.box?.min, "min"), hi = point(spec.box?.max, "max");
    if (!(hi.x > lo.x && hi.y > lo.y && hi.z > lo.z)) fail("box.max must be past box.min on x, y and z.");
    const box = { min: lo, max: hi };
    return { kind: "box", wallId: null, openingId: null, face: null, convex: boxConvex(box), box, depth: null };
  }
  const face = spec.face ?? "left";
  if (face !== "left" && face !== "right") fail('face is "left" or "right" of the wall\'s start-to-end line.');
  if ("opening" in spec) {
    unknownKeys(spec, OPENING_KEYS, "An opening zone takes opening, face and margin.");
    const opening = saved(elements, spec.opening);
    if (!opening) fail(`no opening ${String(spec.opening)} in the model. Pass the id building.wallOpening returned.`);
    const hostId = "hostId" in opening ? opening.hostId : undefined;
    const wall = typeof hostId === "string" ? saved(elements, hostId) : undefined;
    if (wall?.kind !== "wall") fail(`${opening.id} is not in a wall. Only wall openings are read so far.`);
    const voids = hostVoidsOf(elements, wall.id).find((v) => v.elementId === opening.id);
    if (!voids || voids.profile.length < 3) fail(`${opening.id} cuts nothing in wall ${wall.id}.`);
    const xs = voids.profile.map((p: Vec2) => p.x), ys = voids.profile.map((p: Vec2) => p.y);
    return wallZone(elements, levels, wall as Extract<BimElement, { kind: "wall" }>, face,
      [Math.min(...xs), Math.max(...xs)], [Math.min(...ys), Math.max(...ys)], 0, opening.id);
  }
  unknownKeys(spec, WALL_KEYS, "A wall zone takes wall, face, region, behind and margin.");
  const wall = saved(elements, spec.wall);
  if (wall?.kind !== "wall") fail(`no wall ${String(spec.wall)} in the model.`);
  let along: [number, number] | null = null, up: [number, number] | null = null;
  if (spec.region !== undefined) {
    if (!spec.region || typeof spec.region !== "object") fail("give region as { from, to, bottom, top }.");
    unknownKeys(spec.region, REGION_KEYS, "A region takes from, to, bottom and top.");
    along = [lengthMm(spec.region.from, "region.from"), lengthMm(spec.region.to, "region.to")];
    up = [lengthMm(spec.region.bottom, "region.bottom"), lengthMm(spec.region.top, "region.top")];
  }
  const behind = spec.behind === undefined ? 0 : lengthMm(spec.behind, "behind");
  if (behind < 0) fail("behind can't be negative.");
  return wallZone(elements, levels, wall as Extract<BimElement, { kind: "wall" }>, face, along, up, behind, null);
}

function circuitIndex(elements: Elements): ReadonlyMap<string, readonly ServiceCircuit[]> {
  const out = new Map<string, ServiceCircuit[]>();
  for (const link of elementsOfKind(elements, "service_link") as readonly ServiceLink[]) {
    if (link.trade !== "electrical") continue;
    const source = saved(elements, link.source.elementId);
    const panel = source?.kind === "part" ? connectionPartName(elements, source) : link.source.elementId;
    const row: ServiceCircuit = {
      linkId: link.id, circuit: serviceLinkName(elements, link), panel, panelId: link.source.elementId,
      positions: [...link.source.positions].sort((a, b) => a - b),
    };
    const ids = new Set([...link.members.map((m) => m.elementId), ...(link.realizedBy ?? [])]);
    for (const id of ids) {
      const list = out.get(id) ?? [];
      list.push(row);
      out.set(id, list);
    }
  }
  return out;
}

function overlaps(a: Aabb, b: Aabb, grow: number): boolean {
  return a.min.x <= b.max.x + grow && a.max.x + grow >= b.min.x
    && a.min.y <= b.max.y + grow && a.max.y + grow >= b.min.y
    && a.min.z <= b.max.z + grow && a.max.z + grow >= b.min.z;
}

function describe(elements: Elements, el: BimElement): Pick<ServiceInZone, "kind" | "system" | "systemId" | "carries" | "size"> {
  if (el.kind === "run_segment" || el.kind === "run_fitting") {
    const system = saved(elements, el.systemId);
    const sys = system?.kind === "mep_system" ? system : null;
    const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
    return { kind: el.domain, system: sys?.name ?? null, systemId: sys?.id ?? null, carries: sys ? systemKindLabel(sys) : null, size: size ? sizeLabel(size) : null };
  }
  return { kind: partCategory(elements, el) ?? el.kind, system: null, systemId: null, carries: null, size: null };
}

/** A part's type category, or null for anything else. */
function partCategory(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "part") return null;
  const type = saved(elements, el.typeId);
  return type?.kind === "part_type" ? String(type.definition.category) : null;
}

/** Runs, fittings and service parts. A generic part (a sleeve, a facade panel) is not a service. */
function isService(elements: Elements, el: BimElement): boolean {
  if (el.kind === "run_segment" || el.kind === "run_fitting") return true;
  const category = partCategory(elements, el);
  return category !== null && category !== "generic";
}

const mmOut = (v: number): Measure => measure("length", Math.round(v * 10) / 10, "mm");

/** The services in a zone of the model as it is now, the script's own edits included. */
export function servicesIn(ctx: ScriptContext, spec: ServicesInSpec): ServicesInResult {
  return onCompleteWorking(ctx, "checks.servicesIn", (model: ModelState) => {
    const { elements } = model;
    const levels = levelLookup(elements);
    const zone = zoneOf(elements, levels, spec);
    const marginMm = spec.margin === undefined ? DEFAULT_MARGIN_MM : lengthMm(spec.margin, "margin");
    if (marginMm < 0) fail("margin can't be negative.");
    const circuits = circuitIndex(elements);
    const items: ServiceInZone[] = [];
    const notChecked: { id: string; element: string; reason: string }[] = [];
    for (const id of Object.keys(elements).sort()) {
      const el = elements[id];
      if (!el || !isLiveElement(el) || el.id === zone.wallId || el.id === zone.openingId || !isService(elements, el)) continue;
      let shape;
      try {
        shape = elementShape(elements, el, levels);
      } catch {
        shape = null;
      }
      if (!shape || (shape.role !== "mep" && shape.role !== "equipment")) continue;
      if (!overlaps(shape.box, zone.box, marginMm)) continue;
      let pieces: readonly Convex[];
      try {
        pieces = shape.pieces();
      } catch (e) {
        notChecked.push({ id, element: el.kind, reason: e instanceof Error ? e.message : "its body could not be built" });
        continue;
      }
      let gap = Infinity;
      let depth = Infinity;
      for (const piece of pieces) {
        const d = distance(zone.convex, piece);
        if (d > marginMm) continue;
        gap = Math.min(gap, d);
        if (zone.depth) for (const p of piece.points) depth = Math.min(depth, zone.depth(p));
      }
      if (!Number.isFinite(gap)) continue;
      items.push({
        id, element: el.kind, name: elementName(elements, el), ...describe(elements, el),
        depthFromFace: zone.depth && Number.isFinite(depth) ? mmOut(depth) : null,
        gap: mmOut(gap), circuits: circuits.get(id) ?? [],
      });
    }
    items.sort((a, b) => (a.depthFromFace?.value ?? 0) - (b.depthFromFace?.value ?? 0) || a.gap.value - b.gap.value || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const xyz = (p: P3) => ({ x: mmOut(p.x), y: mmOut(p.y), z: mmOut(p.z) });
    return {
      zone: { kind: zone.kind, wallId: zone.wallId, openingId: zone.openingId, face: zone.face, min: xyz(zone.box.min), max: xyz(zone.box.max) },
      margin: mmOut(marginMm), items, notChecked, note: NOTE,
    };
  });
}
