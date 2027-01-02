/**
 * Point classes in a linked scan (#5279, slice 8). A LAS file gives every point a class code, the ASPRS list in the
 * LAS specification (2 ground, 6 building, and so on). A classifier run elsewhere writes them. Here they are read, kept
 * through the voxel sample and used to narrow a cut or a fit to the classes a person names. Nothing here classifies a
 * point: a code is only what the file says.
 *
 * A filter that finds no point is not an error: the caller gets an empty result and `scanClassReason` says why in
 * words (the cloud carries no class, the file holds no point of those classes, or its sample kept none).
 */
import type { ScanCloud } from "./scan-cloud";
import type { ScanCut } from "./scan-fit";

/** How many of a file's points carry one class code. */
export interface ScanClassCount {
  readonly code: number;
  readonly points: number;
}

/** The ASPRS standard class names, LAS 1.4 R15 table 17. Codes 0 to 18. */
const ASPRS_CLASS_NAMES: readonly string[] = [
  "never classified", "unclassified", "ground", "low vegetation", "medium vegetation", "high vegetation", "building",
  "low point (noise)", "reserved (model key-point in LAS 1.1 to 1.3)", "water", "rail", "road surface",
  "reserved (overlap in LAS 1.1 to 1.3)", "wire guard (shield)", "wire conductor (phase)", "transmission tower",
  "wire-structure connector", "bridge deck", "high noise",
];

/** The class's name as the LAS specification gives it: a standard name, "reserved" (19 to 63) or "user defined" (64 to 255). */
export function scanClassName(code: number): string {
  return ASPRS_CLASS_NAMES[code] ?? (code <= 63 ? "reserved" : "user defined");
}

/** `6 building`: the code and its name, for messages. */
export function scanClassLabel(code: number): string {
  return `${code} ${scanClassName(code)}`;
}

/** Checks a class filter: 1 to 32 different whole numbers from 0 to 255. Returns the problem in words, or null. */
export function scanClassesProblem(classes: unknown): string | null {
  if (!Array.isArray(classes) || classes.length < 1 || classes.length > 32) return "Name 1 to 32 point classes, ASPRS codes such as 2 (ground) or 6 (building).";
  for (const c of classes) {
    if (typeof c !== "number" || !Number.isInteger(c) || c < 0 || c > 255) return `Point class ${JSON.stringify(c)} is not a class code: use a whole number from 0 to 255, such as 2 (ground) or 6 (building).`;
  }
  if (new Set(classes).size !== classes.length) return "Name each point class once.";
  return null;
}

type ClassedCloud = Pick<ScanCloud, "linkId" | "classes" | "classCounts">;

/**
 * Why a class filter finds no point in the cloud's sample, or null when the sample has a point of one of the classes.
 * The filter must have passed `scanClassesProblem`.
 */
export function scanClassReason(cloud: ClassedCloud, wanted: readonly number[]): string | null {
  const names = wanted.map(scanClassLabel).join(", ");
  if (!cloud.classes || !cloud.classCounts) return `Point cloud ${cloud.linkId} carries no point classes, so no point is of class ${names}.`;
  const held = cloud.classCounts.filter((c) => c.points > 0);
  if (!held.some((c) => wanted.includes(c.code))) {
    return `Point cloud ${cloud.linkId} holds no point of class ${names}. It holds ${held.map((c) => `${scanClassLabel(c.code)} (${c.points} points)`).join(", ") || "no points"}.`;
  }
  if (!cloud.classes.some((c) => wanted.includes(c))) return `Point cloud ${cloud.linkId}'s sample keeps no point of class ${names}: the file has a few, and one point per sample cube kept others.`;
  return null;
}

/** The sample's points, x y z in model mm, of the wanted classes. Empty when the cloud carries no classes. */
export function scanPointsOfClasses(cloud: Pick<ScanCloud, "points" | "classes">, wanted: readonly number[]): number[] {
  const classes = cloud.classes;
  if (!classes) return [];
  const keep = new Set(wanted);
  const out: number[] = [];
  for (let i = 0; i * 3 + 2 < cloud.points.length; i++) {
    if (keep.has(classes[i] ?? -1)) out.push(cloud.points[3 * i] ?? 0, cloud.points[3 * i + 1] ?? 0, cloud.points[3 * i + 2] ?? 0);
  }
  return out;
}

/**
 * A horizontal cut that keeps each point's class: the sample's points within half the thickness of the height, as
 * `scanCut` takes them, with `classes` one code per x y pair. Only points of `wanted` when given.
 */
export function scanCutWithClasses(cloud: Pick<ScanCloud, "points" | "classes">, atMm: number, thicknessMm: number, wanted?: readonly number[]): ScanCut & { readonly classes: readonly number[] } {
  const half = thicknessMm / 2;
  const keep = wanted ? new Set(wanted) : null;
  const xy: number[] = [];
  const classes: number[] = [];
  const codes = cloud.classes;
  const points = cloud.points;
  for (let i = 0; i * 3 + 2 < points.length; i++) {
    const z = points[3 * i + 2] ?? 0;
    if (z < atMm - half || z > atMm + half) continue;
    const code = codes?.[i];
    if (keep && (code === undefined || !keep.has(code))) continue;
    xy.push(points[3 * i] ?? 0, points[3 * i + 1] ?? 0);
    if (code !== undefined) classes.push(code);
  }
  return { atMm, thicknessMm, xy, classes };
}
