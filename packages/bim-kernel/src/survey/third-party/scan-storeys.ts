/**
 * Storeys and slabs from a scan (#5279, slice 5). Finds the horizontal surfaces of a point cloud sample from a height
 * histogram, pairs them into slabs with a thickness, splits the cloud's height into storey ranges, and proposes each
 * storey's level elevation and wall base and height. Pure geometry on model millimetres: it proposes, and nothing is
 * placed.
 *
 * Adapted from Cloud2BIM (`identify_slabs`, `split_pointcloud_to_storeys` in aux_functions.py and the wall base and
 * height rule in cloud2entities.py, revision cfb10b09ee7a53ac348c65b7e8f0ce8728f9852e), MIT, Copyright (c) 2025
 * Václav Nežerka; the license is in LICENSE-Cloud2BIM.txt beside this file. The method is published in Zbirovský and
 * Nežerka, "Open-source automatic pipeline for efficient conversion of large-scale point clouds to IFC format",
 * Automation in Construction 177 (2025) 106303, doi:10.1016/j.autcon.2025.106303.
 *
 * Kept from upstream: 150 mm height bins counted from the lowest point; a surface is a run of bins holding more than
 * 0.6 of the fullest bin; each surface's height is the median of its points; the first surface is the top of the
 * bottom slab and the last unpaired one the underside of the top slab, both with thicknesses the person states; the
 * surfaces between pair up (a ceiling below, a floor above) into one slab each, with the thickness between them; a
 * storey's range runs from 100 mm below the top of its floor slab to 100 mm above the underside of the slab above.
 *
 * Changed from upstream:
 * - Millimetres, not metres. Bins are half-open, so a point on a bin edge is counted once (upstream dropped it).
 * - The stated thicknesses have no defaults (upstream's config has 0.3 m and 0.4 m): they are the person's inputs.
 * - It refuses in words, with a named reason, when the sample is too small, when a run of full bins is taller than
 *   `maxSurfaceHeightMm` (walls outweigh the floors), when it holds one horizontal surface only, or when it pairs two
 *   surfaces further apart than `maxSlabThicknessMm` (upstream builds whatever it finds).
 * - Slab outlines are the convex plan outline `fitHorizontalPlaneCandidates` gives, not upstream's raster contour.
 * - Wall heights: "through_slab" is upstream's rule for an interior scan (walls stand on the bottom slab's underside,
 *   or on the top of their floor slab, and run up through the slab above), except that upstream stops the bottom
 *   storey's walls at the underside of the slab above when there is more than one storey; here every storey runs to
 *   the top of the slab above. "clear" is upstream's exterior-scan rule: the clear height between slabs.
 * - The histogram is bounded to one million bins. Collapsed slabs and invalid footprints are refused. Sorted
 *   heights count overlapping storey ranges in one pass after sorting.
 * - Empty storey ranges are kept and report no points (upstream drops them silently).
 */

import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../../display-units";
import { convexPlanOutline } from "../scan-fit";

/** How a slab's thickness was found. */
export type ScanSlabThicknessFrom = "paired" | "stated_bottom" | "stated_top";

/** Where walls stand and how high they run in each storey. */
export type ScanStoreyWallRule = "through_slab" | "clear";

/** Why `fitScanStoreys` found no storeys. */
export type ScanStoreysRefusal = "too_few_points" | "no_horizontal_surface" | "single_plane" | "slab_too_thick";

export interface ScanStoreyFitOptions {
  /** The bottom slab's thickness, mm: the scan sees only its top. The person states it. */
  readonly bottomSlabThicknessMm: number;
  /** The top slab's thickness, mm, when the highest surface has no floor above it: the scan sees only its underside. */
  readonly topSlabThicknessMm: number;
  /** Height bin, mm (default 150). */
  readonly binHeightMm?: number;
  /** A bin is part of a horizontal surface when it holds more than this fraction of the fullest bin (default 0.6). */
  readonly peakFraction?: number;
  /** How far a storey's range reaches into the slabs above and below it, mm (default 100). */
  readonly marginMm?: number;
  /** Fewest sample points to fit at all (default 200). */
  readonly minPoints?: number;
  /** A ceiling and the floor above it further apart than this are refused as a slab, mm (default 1500). */
  readonly maxSlabThicknessMm?: number;
  /** A run of full bins taller than this is walls, not a horizontal surface, and is refused, mm (default 600). */
  readonly maxSurfaceHeightMm?: number;
  /** Wall base and height per storey (default "through_slab"). */
  readonly wallRule?: ScanStoreyWallRule;
  /** The units the refusal details print lengths in (default the kernel's default). */
  readonly units?: UnitSystem;
}

/** One horizontal surface the histogram found. */
export interface ScanHorizontalSurface {
  /** The surface's bins, mm: from `fromMm` up to, not including, `toMm`. */
  readonly fromMm: number;
  readonly toMm: number;
  /** The median height of its points, mm. */
  readonly elevationMm: number;
  readonly pointCount: number;
}

export interface ScanSlabFit {
  readonly bottomMm: number;
  readonly topMm: number;
  readonly thicknessMm: number;
  readonly thicknessFrom: ScanSlabThicknessFrom;
  /** Indexes into `surfaces`: the surfaces this slab is made from, lowest first. */
  readonly surfaces: readonly number[];
  /** Counter-clockwise convex plan outline of its surfaces' points, model mm. */
  readonly outlineMm: readonly { readonly x: number; readonly y: number }[];
  readonly areaMm2: number;
  readonly pointCount: number;
}

export interface ScanStoreyFit {
  /** The proposed level elevation: the top of the storey's floor slab, mm. */
  readonly levelElevationMm: number;
  /** The storey's height range in the cloud, mm, margin included. */
  readonly fromMm: number;
  readonly toMm: number;
  /** Sample points inside the range. 0 means the scan saw nothing between these slabs. */
  readonly pointCount: number;
  /** Indexes into `slabs`. */
  readonly floorSlab: number;
  readonly ceilingSlab: number;
  readonly wallBaseMm: number;
  readonly wallTopMm: number;
  readonly wallHeightMm: number;
}

export interface ScanHeightHistogram {
  readonly fromMm: number;
  readonly binHeightMm: number;
  /** Points per bin, lowest first. */
  readonly counts: readonly number[];
  /** A bin holding more points than this is part of a surface. */
  readonly thresholdCount: number;
}

export type ScanStoreysFit =
  | {
    readonly status: "fitted";
    readonly histogram: ScanHeightHistogram;
    readonly surfaces: readonly ScanHorizontalSurface[];
    readonly slabs: readonly ScanSlabFit[];
    readonly storeys: readonly ScanStoreyFit[];
    readonly wallRule: ScanStoreyWallRule;
  }
  | {
    readonly status: "refused";
    readonly reason: ScanStoreysRefusal;
    readonly detail: string;
    readonly histogram: ScanHeightHistogram | null;
    readonly surfaces: readonly ScanHorizontalSurface[];
  };

const round = (n: number, digits = 0) => { const f = 10 ** digits; const r = Math.round(n * f) / f; return Object.is(r, -0) ? 0 : r; };

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? (values[mid] ?? 0) : ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2;
}

function positive(value: number, what: string, max: number): number {
  if (!Number.isFinite(value) || !(value > 0) || value > max) throw new RangeError(`${what} is more than 0 and at most ${lengthText(max, "metric")}.`);
  return value;
}

/**
 * Horizontal surfaces, slabs and storeys from a point cloud sample (flat x, y, z triples in model mm). Deterministic.
 * Refuses, with a named reason and the surfaces it found, rather than guessing.
 */
export function fitScanStoreys(points: readonly number[], options: ScanStoreyFitOptions): ScanStoreysFit {
  const bottomT = positive(options.bottomSlabThicknessMm, "The bottom slab's thickness", 3000);
  const topT = positive(options.topSlabThicknessMm, "The top slab's thickness", 3000);
  const bin = positive(options.binHeightMm ?? 150, "The height bin", 1000);
  const fraction = options.peakFraction ?? 0.6;
  if (!Number.isFinite(fraction) || !(fraction > 0) || !(fraction < 1)) throw new RangeError("The peak fraction is more than 0 and less than 1.");
  const margin = options.marginMm ?? 100;
  if (!Number.isFinite(margin) || margin < 0 || margin > 1000) throw new RangeError("The storey margin is 0 to 1000 mm.");
  const minPoints = options.minPoints ?? 200;
  if (!Number.isInteger(minPoints) || minPoints < 3) throw new RangeError("The fewest points is an integer of at least 3.");
  const maxSlab = positive(options.maxSlabThicknessMm ?? 1500, "The thickest slab", 5000);
  const maxSurface = positive(options.maxSurfaceHeightMm ?? 600, "The tallest surface", 5000);
  const wallRule = options.wallRule ?? "through_slab";
  if (wallRule !== "clear" && wallRule !== "through_slab") throw new RangeError("Choose a clear or through_slab wall rule.");
  if (points.length % 3 || !points.every(Number.isFinite)) throw new RangeError("Provide complete, finite x, y, z triples in mm.");
  const len = (mm: number) => lengthText(mm, options.units ?? DEFAULT_UNIT_SYSTEM);

  const n = Math.floor(points.length / 3);
  if (n < minPoints) {
    return { status: "refused", reason: "too_few_points", detail: `The sample has ${n} points; fitting storeys needs at least ${minPoints}.`, histogram: null, surfaces: [] };
  }
  let zMin = Infinity; let zMax = -Infinity;
  for (let i = 0; i < n; i++) { const z = points[3 * i + 2] ?? 0; zMin = Math.min(zMin, z); zMax = Math.max(zMax, z); }
  const binCount = Math.floor((zMax - zMin) / bin) + 1;
  // Bound the dense diagnostic histogram before allocating. A single outlier or
  // a submillimetre bin can otherwise request gigabytes from a small sample.
  if (!Number.isSafeInteger(binCount) || binCount > 1_000_000) {
    throw new RangeError("The scan spans more than 1,000,000 height bins. Use a larger bin or check the scan units and elevations.");
  }
  const binOf = (z: number) => Math.min(binCount - 1, Math.floor((z - zMin) / bin));
  const counts = new Array<number>(binCount).fill(0);
  for (let i = 0; i < n; i++) { const b = binOf(points[3 * i + 2] ?? 0); counts[b] = (counts[b] ?? 0) + 1; }
  const threshold = fraction * counts.reduce((peak, count) => Math.max(peak, count), 0);
  const histogram: ScanHeightHistogram = { fromMm: round(zMin), binHeightMm: bin, counts, thresholdCount: round(threshold, 1) };

  // Runs of bins over the threshold, lowest first.
  const runs: [number, number][] = [];
  let start = -1;
  for (let b = 0; b <= binCount; b++) {
    const over = b < binCount && (counts[b] ?? 0) > threshold;
    if (over && start < 0) start = b;
    if (!over && start >= 0) { runs.push([start, b]); start = -1; }
  }
  const members: number[][] = runs.map(() => []);
  const membersOf = (r: number): number[] => members[r] ?? [];
  const runOfBin = new Int32Array(binCount).fill(-1);
  runs.forEach(([a, b], r) => { for (let k = a; k < b; k++) runOfBin[k] = r; });
  for (let i = 0; i < n; i++) {
    const r = runOfBin[binOf(points[3 * i + 2] ?? 0)] ?? -1;
    if (r >= 0) membersOf(r).push(i);
  }
  const surfaces: ScanHorizontalSurface[] = runs.map(([a, b], r) => ({
    fromMm: round(zMin + a * bin), toMm: round(zMin + b * bin),
    elevationMm: round(median(membersOf(r).map((i) => points[3 * i + 2] ?? 0))),
    pointCount: membersOf(r).length,
  }));
  const tall = surfaces.find((t) => t.toMm - t.fromMm > maxSurface);
  if (tall) {
    return {
      status: "refused", reason: "no_horizontal_surface", histogram, surfaces,
      detail: `The fullest height bins run from ${len(tall.fromMm)} to ${len(tall.toMm)}, taller than a floor or ceiling (${len(maxSurface)}): walls or other vertical surfaces hold as many points as the floors and ceilings. The method needs floors and ceilings scanned at least as densely as walls.`,
    };
  }
  if (surfaces.length < 2) {
    return {
      status: "refused", reason: "single_plane", histogram, surfaces,
      detail: "The scan holds one horizontal surface only, so there is no floor and ceiling to bound a storey. Check the cloud covers a storey from floor to ceiling.",
    };
  }

  const slabOf = (ids: readonly number[], bottomMm: number, topMm: number, thicknessFrom: ScanSlabThicknessFrom): ScanSlabFit => {
    const xy = ids.flatMap((s) => membersOf(s).map((i) => ({ x: points[3 * i] ?? 0, y: points[3 * i + 1] ?? 0 })));
    const { outlineMm, areaMm2 } = convexPlanOutline(xy, 25);
    return {
      bottomMm: round(bottomMm), topMm: round(topMm), thicknessMm: round(topMm - bottomMm), thicknessFrom,
      surfaces: ids, outlineMm, areaMm2, pointCount: xy.length,
    };
  };
  const slabs: ScanSlabFit[] = [];
  const first = surfaces[0];
  if (first) slabs.push(slabOf([0], first.elevationMm - bottomT, first.elevationMm, "stated_bottom"));
  let s = 1;
  for (; s + 1 < surfaces.length; s += 2) {
    const below = surfaces[s]; const above = surfaces[s + 1];
    if (!below || !above) break;
    if (above.elevationMm - below.elevationMm > maxSlab) {
      return {
        status: "refused", reason: "slab_too_thick", histogram, surfaces,
        detail: `The surfaces at ${len(below.elevationMm)} and ${len(above.elevationMm)} would pair into a slab ${len(above.elevationMm - below.elevationMm)} thick, more than ${len(maxSlab)}. A surface may be missing or extra (a mezzanine, a large table): check the histogram.`,
      };
    }
    slabs.push(slabOf([s, s + 1], below.elevationMm, above.elevationMm, "paired"));
  }
  const last = surfaces[s];
  if (last) {
    slabs.push(slabOf([s], last.elevationMm, last.elevationMm + topT, "stated_top"));
  }

  if (slabs.some((slab) => slab.areaMm2 <= 0 || slab.thicknessMm <= 0)) {
    return {
      status: "refused", reason: "no_horizontal_surface", histogram, surfaces,
      detail: "The sample does not establish a slab with positive thickness and a valid plan outline. Check the units and scan coverage.",
    };
  }
  // Both bounds advance with each storey, including where their margins overlap.
  // Count each open interval without rescanning every sample for every storey.
  const heights = Array.from({ length: n }, (_, i) => points[3 * i + 2] as number).sort((a, b) => a - b);
  let lower = 0, upper = 0;
  const storeys: ScanStoreyFit[] = [];
  for (let i = 0; i + 1 < slabs.length; i++) {
    const floor = slabs[i]; const ceiling = slabs[i + 1];
    if (!floor || !ceiling) break;
    const fromMm = floor.topMm - margin; const toMm = ceiling.bottomMm + margin;
    if (ceiling.bottomMm <= floor.topMm) {
      return { status: "refused", reason: "no_horizontal_surface", histogram, surfaces,
        detail: "The floor and ceiling are indistinguishable at millimetre precision. Check the scan units." };
    }
    while (lower < n && (heights[lower] as number) <= fromMm) lower++;
    while (upper < n && (heights[upper] as number) < toMm) upper++;
    const count = upper - lower;
    const wallBaseMm = wallRule === "clear" || i > 0 ? floor.topMm : floor.bottomMm;
    const wallTopMm = wallRule === "clear" ? ceiling.bottomMm : ceiling.topMm;
    storeys.push({
      levelElevationMm: floor.topMm, fromMm: round(fromMm), toMm: round(toMm), pointCount: count, floorSlab: i, ceilingSlab: i + 1,
      wallBaseMm, wallTopMm, wallHeightMm: round(wallTopMm - wallBaseMm),
    });
  }
  return { status: "fitted", histogram, surfaces, slabs, storeys, wallRule };
}
