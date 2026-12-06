// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, hostVoidsOf, isPlaced, parseDigest, pointInPolygon, type ModelState } from "@permitzip/bim-kernel";
import { readArchitectureRoof } from "@permitzip/bim-first-party";
import { frameOf } from "@permitzip/bim-pack-structural";
import { convert, isUnitCode } from "@permitzip/bim-units";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const station = z.number().finite().nonnegative().max(100_000_000);
const loadKinds = ["operating", "maintenance", "uplift"] as const;
const loadKind = z.enum(loadKinds);
const component = z.strictObject({ value: z.number().finite(), unit: z.string().max(20) });
const selectionSchema = z.strictObject({ schema: z.literal("roof-load-interface-selection/v1"), modelId: id, roofId: id,
  sourceDigest: z.string().regex(CONTENT_DIGEST_RE), rows: z.array(z.strictObject({ partId: id, loadCases: z.array(loadKind).min(1).max(3),
    supports: z.array(z.strictObject({ id, beamId: id, stationMm: station })).min(1).max(12) })).min(1).max(24) });
const loadSchema = z.strictObject({ schema: z.literal("roof-load-source/v1"), rows: z.array(z.strictObject({ id, partId: id, case: loadKind,
  axes: id, supportIds: z.array(id).min(1).max(12), fx: component.optional(), fy: component.optional(), fz: component.optional() })).max(72) });

export class RoofLoadError extends Error {}

function read<T>(schema: z.ZodType<T>, bytes: Uint8Array, description: string): T {
  if (!bytes.byteLength || bytes.byteLength > 1024 * 1024) throw new RoofLoadError(`Choose a nonempty ${description} file smaller than 1 MiB.`);
  try { return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw new RoofLoadError(`The ${description} file has an unsupported roof load evidence shape.`); }
}

function hash(bytes: Uint8Array, pin?: string): string {
  const parsed = pin === undefined ? null : parseDigest(pin);
  if (pin !== undefined && (!parsed || !CONTENT_DIGEST_RE.test(pin))) throw new RoofLoadError("Use an exact SHA-256, SHA-384 or SHA-512 digest.");
  const alg = parsed?.alg ?? "sha512";
  return `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
}

function forceN(input: z.infer<typeof component> | undefined): number | null {
  if (!input || !isUnitCode(input.unit)) return null;
  try {
    const force = convert(input.value, input.unit, "N");
    return Number.isFinite(force) ? force : null;
  } catch { return null; }
}

const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

/** Record geometric and source evidence for an explicitly selected roof handoff. No support inference or structural analysis. */
export function inspectRoofLoadInterface(model: ModelState, select: Uint8Array, bytes: Uint8Array, reviewed?: string) {
  const scope = read(selectionSchema, select, "selection");
  if (model.modelId !== scope.modelId) throw new RoofLoadError("This is not the selected native model.");
  if (!bytes.byteLength || bytes.byteLength > 1024 * 1024) throw new RoofLoadError("Choose a nonempty structured load source smaller than 1 MiB.");
  if (hash(bytes, scope.sourceDigest) !== scope.sourceDigest) throw new RoofLoadError("The supplied load source bytes differ from the retained pin.");
  const load = read(loadSchema, bytes, "load source");
  const selection = new Map(scope.rows.map((row) => [row.partId, row]));
  if (selection.size !== scope.rows.length || !unique(load.rows.map((row) => row.id)) ||
    !unique(load.rows.map((row) => `${row.partId}|${row.case}`)) || scope.rows.some((row) => !unique(row.loadCases) || !unique(row.supports.map(({ id }) => id))) ||
    load.rows.some((row) => !selection.get(row.partId)?.loadCases.includes(row.case))) {
    throw new RoofLoadError("Use distinct equipment, named stations and source rows, with each source case belonging to selected equipment.");
  }
  const live = (id: string) => {
    const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    return el?.id === id && !("deleted" in el && el.deleted === true) ? el : undefined;
  };
  const roof = live(scope.roofId);
  const placement = roof ? readArchitectureRoof(roof) : null;
  if (!placement || placement.outline.length < 3 || live(placement.levelId)?.kind !== "level") {
    throw new RoofLoadError("Choose a known native roof with a readable plan and saved level.");
  }
  const roofLevelId = placement.levelId;
  const voids = hostVoidsOf(model.elements, scope.roofId).map(({ profile }) => profile);
  const frame = frameOf(model);
  const beams = new Map(frame.beams.map((beam) => [String(beam.id), beam]));
  const ids = new Set<string>([scope.roofId, roofLevelId]);
  const rows = scope.rows.map(({ partId, loadCases, supports }) => {
    ids.add(partId);
    const part = live(partId), placed = part?.kind === "part" && isPlaced(part) ? part : null;
    const issues: string[] = [];
    if (placed) { ids.add(placed.levelId); ids.add(placed.typeId); if (placed.host && "elementId" in placed.host) ids.add(placed.host.elementId); }
    if (!placed || live(placed.typeId)?.kind !== "part_type" || live(placed.levelId)?.kind !== "level") issues.push("equipment_placement_or_type_not_read");
    if (placed && (placed.levelId !== roofLevelId || !pointInPolygon(placed.position, placement.outline) ||
        voids.some((hole) => pointInPolygon(placed.position, hole)))) issues.push("equipment_reference_point_not_on_selected_roof_plan");
    const supportStations = supports.map(({ id, beamId, stationMm }) => {
      ids.add(beamId);
      const beam = beams.get(beamId), record = live(beamId);
      if (beam) ids.add(beam.levelId);
      if (record?.kind === "beam" && record.typeId) ids.add(record.typeId);
      const length = beam ? Math.hypot(beam.end.x - beam.start.x, beam.end.y - beam.start.y) : 0;
      const t = stationMm / length;
      const point = beam && record?.kind === "beam" && beam.levelId === roofLevelId && length > 0 && t <= 1 ? {
        x: beam.start.x + t * (beam.end.x - beam.start.x), y: beam.start.y + t * (beam.end.y - beam.start.y), z: beam.startZMm + t * (beam.endZMm - beam.startZMm),
      } : null;
      if (!point || !Object.values(point).every(Number.isFinite)) issues.push(`support_station_not_read:${id}`);
      const isAuthoredHost = placed?.host?.kind === "element" && placed.host.elementId === beamId && placed.host.stationMm === stationMm;
      return { id, beamId, stationMm, pointMm: point && Object.values(point).every(Number.isFinite) ? point : null, isAuthoredHost };
    });
    if (placed?.host?.kind === "element" && !supportStations.some(({ isAuthoredHost }) => isAuthoredHost)) issues.push("authored_beam_host_not_in_supplied_station_scope");
    const selected = new Set(supportStations.map(({ id }) => id));
    const cases = loadCases.map((kind) => {
      const row = load.rows.find((row) => row.partId === partId && row.case === kind);
      const problems: string[] = [];
      if (!row) problems.push("missing_load_case");
      if (row && row.axes !== "model_xyz") problems.push("unsupported_load_axes");
      if (row && (!unique(row.supportIds) || row.supportIds.length !== selected.size || row.supportIds.some((id) => !selected.has(id)))) problems.push("source_support_scope_mismatch");
      const force = row ? { x: forceN(row.fx), y: forceN(row.fy), z: forceN(row.fz) } : null;
      if (force && Object.values(force).some((n) => n === null)) problems.push("missing_or_wrong_force_unit");
      return { kind, sourceRow: row?.id ?? null, axes: row?.axes ?? null, forceN: problems.length ? null : force, problems };
    });
    return { partId, location: placed ? { levelId: placed.levelId, pointMm: placed.position, offsetAboveLevelMm: placed.offsetMm,
      rotationDeg: placed.rotationDeg, nativeHost: placed.host ?? null } : null, supportStations, cases, issues };
  });
  const records = [...ids].sort().map((id) => ({ id, record: live(id) ?? null }));
  const basisDigest = hash(canonicalBytes({ scope, records, voids }), reviewed);
  const standing = reviewed === undefined ? "not_replayed" : basisDigest === reviewed ? "matches_review" : "review_stale";
  const unresolved = standing === "review_stale" || rows.some(({ issues, cases }) => issues.length > 0 || cases.some(({ problems }) => problems.length));
  return { schema: "roof-load-interface-review/v1", purpose: "reference_only_no_structural_approval", roofId: scope.roofId, roofLevelId,
    sourceDigest: scope.sourceDigest, basisDigest, standing, unresolved, rows };
}
