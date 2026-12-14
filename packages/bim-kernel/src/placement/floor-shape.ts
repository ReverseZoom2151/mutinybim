import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { BimElement, Vec2 } from "../types";
import { resolveLevelRef } from "../levels";
import { areaRingsProblem } from "./area-holes";
import { flatSlabTopOffsetMm } from "./slab-top";

export interface FloorShapeSeed {
  readonly unit: "mm" | "ft";
  readonly elevation: Measure;
  readonly offset: Measure;
  readonly outline: readonly { readonly x: Measure; readonly y: Measure }[];
  readonly holes: readonly (readonly { readonly x: Measure; readonly y: Measure }[])[];
}

/** Copy only geometric values, even from a serialized object with extra keys. */
export function cleanFloorShape(raw: FloorShapeSeed): FloorShapeSeed {
  if ((raw.unit !== "mm" && raw.unit !== "ft") || raw.holes.length > 64 ||
      raw.holes.reduce((n, ring) => n + ring.length, raw.outline.length) > 4096) {
    throw new Error("Choose mm or ft, up to 64 holes and 4096 corners.");
  }
  const length = (m: Measure) => {
    if (m.kind !== "length" || !Number.isFinite(m.value)) throw new Error("Use finite lengths for each coordinate and elevation.");
    return Math.round(measureIn(m, "mm") * 1000) / 1000;
  };
  const ring = (points: FloorShapeSeed["outline"]) => points.map(p => ({ x: length(p.x), y: length(p.y) }));
  const outline = ring(raw.outline), holes = raw.holes.map(ring);
  const issue = areaRingsProblem(outline, holes);
  if (issue) throw new Error(issue);
  return seed(raw.unit, length(raw.elevation), length(raw.offset), outline, holes);
}

function seed(unit: FloorShapeSeed["unit"], elevation: number, offset: number, outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]) {
  const size = (n: number) => measure("length", n, "mm");
  const ring = (points: readonly Vec2[]) => points.map(p => ({ x: size(p.x), y: size(p.y) }));
  return { unit, elevation: size(elevation), offset: size(offset), outline: ring(outline), holes: holes.map(ring) };
}

export function captureFloorShape(slab: BimElement, levels: readonly BimElement[], unit: FloorShapeSeed["unit"]): FloorShapeSeed {
  if (slab.kind !== "slab") throw new Error("Select one flat floor slab.");
  const p = slab.placement;
  if (p && (p.kind !== "area" || p.slope || !Number.isFinite(p.offsetMm))) throw new Error("Only flat floor areas can start a new alternative.");
  const datum = p?.levelId ?? slab.partition?.level;
  const available = levels.filter(l => l.kind === "level");
  const found = datum && resolveLevelRef(available, datum);
  if (!found || !found.ok) throw new Error("Read the floor's unambiguous level before copying its shape.");
  if (slab.partition?.level) {
    const partition = resolveLevelRef(available, slab.partition.level);
    if (!partition.ok || partition.level.id !== found.level.id) throw new Error("The floor and its placement disagree about the level.");
  }
  return cleanFloorShape(seed(unit, found.level.elevationMm, flatSlabTopOffsetMm(slab), slab.outline, p?.holes ?? []));
}
