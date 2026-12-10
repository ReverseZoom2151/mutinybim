import { matchesContentDigest, parseContentDigest, selfIntersects, SITE_ID, siteMapConversion, siteOf, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";

/**
 * A cadastral parcel footprint read from one pinned GeoJSON or WKT file, as
 * evidence beside the model. The file must name the same projected CRS the
 * saved site uses (WKT has no CRS of its own, so the caller names it); no
 * reprojection, lookup or feed access. The footprint is placed through the
 * site's own shared-coordinate frame and never written to the model here:
 * keeping it is a normal `create_zone` the person approves separately
 * (`civil.reviewCadastralParcel` proposes it in a script run; `mutiny review
 * cadastral` prints it).
 */

export const CADASTRAL_MAX_BYTES = 1024 * 1024;
export const CADASTRAL_MAX_VERTICES = 1000;

export class CadastralRefusal extends Error {}

type CreateZone = Extract<Command, { type: "create_zone" }>;
type ParcelPromotion = CreateZone & { readonly purpose: "civil.parcel"; readonly outline: NonNullable<CreateZone["outline"]> };

/** Millimetres per one of the site CRS's linear units. */
const MM_PER_UNIT: Readonly<Record<string, number>> = { m: 1000, ft: 304.8, ftUS: 1_200_000 / 3937 };

export interface CadastralReview {
  readonly status: "reviewed";
  readonly source: { readonly digest: string; readonly format: "geojson" | "wkt"; readonly crsCode: string; readonly linearUnit: string; readonly gridScaleFactor: number };
  readonly modelId: string;
  readonly revision: number;
  /** Ring vertices, closing vertex dropped, in the order the file gives them. */
  readonly vertices: number;
  readonly areaM2: number;
  readonly perimeterM: number;
  /** Shared (site) coordinates, mm, and model plan coordinates, mm. */
  readonly shared: readonly { readonly eastWest: number; readonly northSouth: number }[];
  readonly model: readonly Vec2[];
  readonly comparison?: {
    readonly zoneId: string;
    readonly toleranceMm: number;
    /** Farthest a vertex of either outline lies from the other outline, mm. */
    readonly maxDistanceMm: number;
    readonly class: "within_tolerance" | "outside_tolerance";
  };
  /** What would keep it in the model. Not run: a person runs it as a normal, approved edit. */
  readonly promotion: { readonly applied: false; readonly command: ParcelPromotion | null; readonly note: string };
}

type Ring = readonly (readonly [number, number])[];

const finitePair = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number" && Number.isFinite(n));

/** EPSG:2283, urn:ogc:def:crs:EPSG::2283 or an OGC http URI, as EPSG:2283. */
function crsName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const code = /^(?:EPSG:|urn:ogc:def:crs:EPSG:[\d.]*:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[\d.]+\/)(\d{3,6})$/i.exec(name.trim())?.[1];
  return code ? `EPSG:${code}` : null;
}

function geojsonRing(text: string): { ring: Ring; crs: string | null } {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new CadastralRefusal("The file isn't valid JSON."); }
  const root = doc as { type?: unknown; crs?: { type?: unknown; properties?: { name?: unknown } }; features?: unknown; geometry?: unknown };
  const crs = root?.crs === undefined ? null : root.crs?.type === "name" ? crsName(root.crs.properties?.name) : null;
  if (root?.crs !== undefined && crs === null) throw new CadastralRefusal("The file's crs member doesn't name an EPSG code this review reads.");
  const features = root?.type === "FeatureCollection" ? root.features : root?.type === "Feature" ? [root] : root?.type === "Polygon" ? [{ geometry: root }] : null;
  if (!Array.isArray(features) || features.length !== 1) throw new CadastralRefusal("Give one parcel: one Polygon, one Feature or a FeatureCollection with one feature.");
  const geometry = (features[0] as { geometry?: { type?: unknown; coordinates?: unknown } } | null | undefined)?.geometry;
  if (geometry?.type !== "Polygon" || !Array.isArray(geometry.coordinates)) throw new CadastralRefusal("The parcel must be one Polygon.");
  if (geometry.coordinates.length !== 1) throw new CadastralRefusal("The parcel must be one outer ring with no holes.");
  const ring = geometry.coordinates[0];
  if (!Array.isArray(ring) || !ring.every(finitePair)) throw new CadastralRefusal("Every vertex must be two finite numbers.");
  return { ring: ring.map((p) => [p[0], p[1]] as const), crs };
}

function wktRing(text: string): Ring {
  const body = /^\s*POLYGON\s*\(\s*\(([^()]*)\)\s*\)\s*$/i.exec(text)?.[1];
  if (body === undefined) throw new CadastralRefusal("Give one WKT POLYGON with one ring and no holes.");
  return body.split(",").map((pair) => {
    const values = pair.trim().split(/\s+/);
    const nums = values.map(Number);
    if (nums.length !== 2 || !nums.every(Number.isFinite) || !values.every((value) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) {
      throw new CadastralRefusal("Every vertex must be two finite decimal numbers.");
    }
    return [nums[0]!, nums[1]!] as const;
  });
}

function signedArea(points: readonly Vec2[]): number {
  let twice = 0;
  const origin = points[0]!;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    twice += (a.x - origin.x) * (b.y - origin.y) - (b.x - origin.x) * (a.y - origin.y);
  }
  return twice / 2;
}

function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Farthest a vertex of either closed outline lies from the other outline. */
function outlineDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  const far = (from: readonly Vec2[], to: readonly Vec2[]) =>
    Math.max(...from.map((p) => Math.min(...to.map((q, i) => segmentDistance(p, q, to[(i + 1) % to.length]!)))));
  return Math.max(far(a, b), far(b, a));
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

export interface CadastralReviewOptions {
  /** The content digest recorded for the file: `sha512:`, `sha384:` or `sha256:` and hex. */
  readonly digest: string;
  readonly crsCode: string;
  readonly fileName: string;
  readonly compareZoneId?: string;
  readonly toleranceMm?: number;
  /** The level a promoted parcel zone would sit on. Absent: no promotion command is offered. */
  readonly levelId?: string;
}

/**
 * Review one pinned parcel file through the saved site frame. `source` is the
 * file's exact bytes, or its text (checked as UTF-8 bytes). Nothing is
 * written: the result carries the `create_zone` a person may run to keep it.
 */
export async function reviewCadastralFootprint(model: ModelState, source: Uint8Array | string, options: CadastralReviewOptions): Promise<CadastralReview> {
  const bytes = typeof source === "string" ? new TextEncoder().encode(source) : source;
  if (bytes.length > CADASTRAL_MAX_BYTES) throw new CadastralRefusal("The parcel file is larger than 1 MiB.");
  const pin = parseContentDigest(options.digest);
  if (!pin) throw new CadastralRefusal("Give the file's recorded digest as sha512:, sha384: or sha256: and lowercase hex.");
  if (!await matchesContentDigest(bytes, options.digest)) throw new CadastralRefusal(`The parcel file's bytes don't match the ${pin.alg} digest you recorded for it.`);
  const declared = crsName(options.crsCode);
  if (!declared) throw new CadastralRefusal("Name the file's CRS as an EPSG code, for example EPSG:2283.");
  const site = siteOf(model);
  const crs = site.crs;
  if (model.elements[SITE_ID]?.kind !== "site" || !crs?.crsCode || crsName(crs.crsCode) !== declared) {
    throw new CadastralRefusal(`The saved site's CRS is ${crs?.crsCode ?? "not set"}, not ${declared}. This review doesn't reproject. Set the site's CRS, or export the parcel in the site's CRS.`);
  }
  if (!crs.linearUnit || MM_PER_UNIT[crs.linearUnit] === undefined) throw new CadastralRefusal("Set the site CRS's linear unit before reading coordinates in it.");
  if (!Number.isFinite(site.trueNorthDeg) || ![site.basePoint?.x, site.basePoint?.y, site.basePoint?.z,
    site.basePointShared?.eastWest, site.basePointShared?.northSouth, site.basePointShared?.elevation].every(Number.isFinite)) {
    throw new CadastralRefusal("The saved site's base point or true north is unreadable.");
  }
  const map = siteMapConversion(site);
  if (!Object.values(map).every(Number.isFinite) || !(map.scale > 0)) throw new CadastralRefusal("Set a finite, positive grid scale in the saved site frame.");

  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new CadastralRefusal("The parcel file isn't UTF-8 text."); }
  const format = /\.wkt$/i.test(options.fileName) ? "wkt" : /\.(geo)?json$/i.test(options.fileName) ? "geojson" : null;
  if (!format) throw new CadastralRefusal("Give a .geojson, .json or .wkt file.");
  let ring: Ring;
  if (format === "geojson") {
    const read = geojsonRing(text);
    // RFC 7946 GeoJSON without a crs member means WGS84 longitude and latitude; never assume a projected CRS.
    if (read.crs === null) throw new CadastralRefusal("The GeoJSON names no CRS, which means WGS84 longitude and latitude. Export it with a crs member in the site's projected CRS.");
    if (read.crs !== declared) throw new CadastralRefusal(`The GeoJSON names ${read.crs}, not ${declared}.`);
    ring = read.ring;
  } else {
    ring = wktRing(text);
  }
  const first = ring[0];
  const last = ring.at(-1);
  if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) throw new CadastralRefusal("The ring isn't closed: its last vertex must repeat the first.");
  const open = ring.slice(0, -1);
  if (open.length < 3 || open.length > CADASTRAL_MAX_VERTICES) throw new CadastralRefusal(`The ring needs 3 to ${CADASTRAL_MAX_VERTICES} vertices.`);

  const perUnit = MM_PER_UNIT[crs.linearUnit]!;
  const shared = open.map(([e, n]) => ({ eastWest: e * perUnit, northSouth: n * perUnit }));
  // Invert the saved model-to-grid transform that IFC uses. The translation
  // is the projected internal origin; scale applies to offsets from it.
  const modelPoints = shared.map((s) => {
    const x = (s.eastWest - map.eastings * 1000) / map.scale;
    const y = (s.northSouth - map.northings * 1000) / map.scale;
    return { x: round(map.xAxisAbscissa * x + map.xAxisOrdinate * y), y: round(-map.xAxisOrdinate * x + map.xAxisAbscissa * y) };
  });
  if (modelPoints.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) throw new CadastralRefusal("A vertex falls outside the usable site coordinate range.");
  if (new Set(modelPoints.map(({ x, y }) => JSON.stringify([x, y]))).size !== modelPoints.length || selfIntersects(modelPoints)) {
    throw new CadastralRefusal("The parcel ring repeats a vertex or crosses itself.");
  }
  const area = signedArea(modelPoints);
  const perimeter = modelPoints.reduce((sum, p, i) => sum + Math.hypot(modelPoints[(i + 1) % modelPoints.length]!.x - p.x, modelPoints[(i + 1) % modelPoints.length]!.y - p.y), 0);
  if (!Number.isFinite(area) || !Number.isFinite(perimeter)) throw new CadastralRefusal("The parcel's area or distance exceeds the usable site coordinate range.");
  if (Math.abs(area) < 1) throw new CadastralRefusal("The ring has no area.");

  let comparison: CadastralReview["comparison"];
  if (options.compareZoneId !== undefined) {
    const zone = model.elements[options.compareZoneId];
    if (zone?.kind !== "zone" || zone.bounds?.kind !== "outline") throw new CadastralRefusal(`${options.compareZoneId} isn't an outlined zone in this model.`);
    const toleranceMm = options.toleranceMm ?? 10;
    if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) throw new CadastralRefusal("Choose a positive tolerance in millimetres.");
    const maxDistanceMm = round(outlineDistance(modelPoints, zone.bounds.outline));
    comparison = { zoneId: options.compareZoneId, toleranceMm, maxDistanceMm, class: maxDistanceMm <= toleranceMm ? "within_tolerance" : "outside_tolerance" };
  }

  const level = options.levelId === undefined ? undefined : model.elements[options.levelId];
  if (options.levelId !== undefined && level?.kind !== "level") throw new CadastralRefusal(`${options.levelId} isn't a level in this model.`);
  return {
    status: "reviewed",
    source: { digest: options.digest, format, crsCode: declared, linearUnit: crs.linearUnit, gridScaleFactor: map.scale },
    modelId: model.modelId,
    revision: model.revision,
    vertices: open.length,
    areaM2: round(Math.abs(area) / 1e6, 3),
    perimeterM: round(perimeter / 1000, 3),
    shared: shared.map((s) => ({ eastWest: round(s.eastWest), northSouth: round(s.northSouth) })),
    model: modelPoints,
    ...(comparison ? { comparison } : {}),
    promotion: {
      applied: false,
      command: options.levelId === undefined ? null : {
        type: "create_zone", zoneId: `parcel-${pin.hex.slice(0, 12)}`, name: "Cadastral parcel", purpose: "civil.parcel",
        outline: { levelId: options.levelId, outline: modelPoints },
      },
      note: "Nothing was added to the model. To keep the parcel, run this as a normal edit and approve it.",
    },
  };
}
