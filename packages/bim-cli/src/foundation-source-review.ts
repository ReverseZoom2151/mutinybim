// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, modelToShared, parseDigest, SITE_ID, siteOf, type ModelState, type SitePoint } from "@permitzip/bim-kernel";
import { frameSupportsOf } from "@permitzip/bim-pack-structural";
import { convert, isUnitCode, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const unitValue = z.strictObject({ value: z.number().finite(), unit: z.string().min(1).max(16) });
const COMPONENTS = ["fx", "fy", "fz", "mx", "my", "mz"] as const;
const selectionSchema = z.strictObject({
  schema: z.literal("foundation-source-selection/v1"), modelId: id, padIds: z.array(id).min(1).max(24),
  sourceDigest: z.string().regex(CONTENT_DIGEST_RE), crsCode: id, verticalDatum: id,
  reactionAxes: z.enum(["model_xyz", "east_north_up"]), loadCases: z.array(id).min(1).max(16),
  lines: z.array(z.strictObject({ id, from: id, to: id })).max(24),
});
const sourceSchema = z.strictObject({
  schema: z.literal("foundation-source-rows/v1"),
  anchors: z.array(z.strictObject({ id, padId: id, levelId: id, row: id, axes: z.string().max(40),
    x: unitValue, y: unitValue, levelOffset: unitValue })).max(100),
  ground: z.array(z.strictObject({ padId: id, row: id, verticalDatum: id, elevation: unitValue })).max(100),
  reactions: z.array(z.strictObject({ padId: id, anchorId: id.optional(), row: id, loadCase: id, axes: z.string().max(40),
    values: z.partialRecord(z.enum(COMPONENTS), unitValue) })).max(100),
});

export class FoundationSourceError extends Error {}

function exactDigest(bytes: Uint8Array, digest?: string): string {
  const parsed = digest === undefined ? null : parseDigest(digest);
  if (digest !== undefined && (!parsed || !CONTENT_DIGEST_RE.test(digest))) throw new FoundationSourceError("Use an exact SHA-256, SHA-384 or SHA-512 digest.");
  const algorithm = parsed?.alg ?? "sha512";
  return `${algorithm}:${createHash(algorithm).update(bytes).digest("hex")}`;
}

function parse<T>(bytes: Uint8Array, schema: z.ZodType<T>, label: string): T {
  try { return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw new FoundationSourceError(`The ${label} file does not use the supported foundation evidence shape.`); }
}

function as(value: z.infer<typeof unitValue> | undefined, target: UnitCode): number | null {
  if (!value || !isUnitCode(value.unit)) return null;
  try {
    const n = convert(value.value, value.unit, target);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

const duplicate = (list: readonly string[]) => new Set(list).size !== list.length;
const finitePoint = (p: SitePoint): boolean => [p.x, p.y, p.z].every(Number.isFinite);

/** Review structured source rows and the exact native reference position. Never performs a footing calculation. */
export function inspectFoundationSource(model: ModelState, selectionBytes: Uint8Array, sourceBytes: Uint8Array, reviewed?: string) {
  if (selectionBytes.byteLength > 16 * 1024 || sourceBytes.byteLength === 0 || sourceBytes.byteLength > 1024 * 1024) {
    throw new FoundationSourceError("Choose a selection under 16 KiB and a nonempty structured source under 1 MiB.");
  }
  const selection = parse(selectionBytes, selectionSchema, "selection");
  if (selection.modelId !== model.modelId) throw new FoundationSourceError("This is not the selected native model.");
  if (exactDigest(sourceBytes, selection.sourceDigest) !== selection.sourceDigest) throw new FoundationSourceError("The supplier source bytes do not match the retained digest.");
  const source = parse(sourceBytes, sourceSchema, "supplier source");
  const rowIds = [...source.anchors, ...source.ground, ...source.reactions].map(({ row }) => row);
  const selected = new Set(selection.padIds);
  if (selected.size !== selection.padIds.length || duplicate(selection.loadCases) || duplicate(selection.lines.map(({ id }) => id)) ||
      duplicate(rowIds) || duplicate(source.anchors.map(({ id }) => id)) || duplicate(source.reactions.map(({ padId, anchorId, loadCase }) => `${padId}|${anchorId ?? ""}|${loadCase}`)) ||
      [...source.anchors, ...source.ground, ...source.reactions].some(({ padId }) => !selected.has(padId))) {
    throw new FoundationSourceError("Use distinct source rows, anchor IDs and reaction targets only for the selected native pads.");
  }
  const site = siteOf(model);
  const frameMatches = model.elements[SITE_ID]?.kind === "site" && site.crs?.crsCode === selection.crsCode && site.crs.verticalDatum === selection.verticalDatum &&
    finitePoint(site.basePoint) && [site.basePointShared.eastWest, site.basePointShared.northSouth, site.basePointShared.elevation, site.trueNorthDeg].every(Number.isFinite);
  const native = new Map(frameSupportsOf(model).footings.filter(({ id }) => selected.has(id)).map((row) => [row.id, row]));
  const levelIds = new Set([...source.anchors.map(({ levelId }) => levelId), ...[...native.values()].map(({ levelId }) => levelId)]);
  const ids = [...new Set([SITE_ID, ...selection.padIds, ...levelIds])].sort();
  const basisDigest = exactDigest(canonicalBytes({ selection,
    records: ids.map((id) => Object.hasOwn(model.elements, id) ? model.elements[id] : null) }), reviewed);
  const standing = reviewed === undefined ? "not_replayed" : basisDigest === reviewed ? "matches_review" : "review_stale";
  const shared = (p: SitePoint | null) => p && frameMatches ? modelToShared(site, p) : null;
  const anchors = source.anchors.map(({ id, padId, levelId, row, axes, x, y, levelOffset }) => {
    const level = model.elements[levelId];
    const nx = as(x, "mm"), ny = as(y, "mm"), offset = as(levelOffset, "mm");
    const problem = !native.has(padId) ? "missing_native_pad" : level?.kind !== "level" ? "missing_anchor_level" : axes !== "model_xyz" ? "wrong_anchor_axes" :
      nx === null || ny === null || offset === null || !Number.isFinite(level.elevationMm + offset) ? "invalid_anchor_length" : null;
    const modelMm = !problem && nx !== null && ny !== null && offset !== null && level?.kind === "level" ? { x: nx, y: ny, z: level.elevationMm + offset } : null;
    return { id, padId, levelId, row, axes, modelMm, sharedMm: shared(modelMm), problem };
  });
  const byAnchor = new Map(anchors.map((anchor) => [anchor.id, anchor]));
  const lines = selection.lines.map(({ id, from, to }) => {
    const start = byAnchor.get(from)?.modelMm, end = byAnchor.get(to)?.modelMm;
    const runMm = start && end ? Math.hypot(end.x - start.x, end.y - start.y) : 0;
    const riseMm = start && end ? end.z - start.z : 0;
    const slopePercent = riseMm / runMm * 100;
    return { id, from, to, result: runMm > 0 && Number.isFinite(slopePercent) ? { runMm, riseMm, slopePercent } : null };
  });
  const ground = source.ground.map(({ padId, row, verticalDatum, elevation }) => {
    const elevationMm = as(elevation, "mm");
    const problem = !native.has(padId) ? "missing_native_pad" : !frameMatches || verticalDatum !== selection.verticalDatum ? "wrong_ground_datum" : elevationMm === null ? "invalid_ground_length" : null;
    return { padId, row, verticalDatum, elevationMm: problem ? null : elevationMm, problem };
  });
  const reactions = source.reactions.map(({ padId, anchorId, row, axes, loadCase, values }) => {
    const tiedAnchor = anchorId === undefined ? null : byAnchor.get(anchorId);
    const anchorBad = anchorId !== undefined && (!tiedAnchor?.modelMm || tiedAnchor.padId !== padId);
    const problems: string[] = [];
    if (!native.has(padId)) problems.push("missing_native_pad");
    if (anchorBad) problems.push("wrong_reaction_anchor");
    if (axes !== selection.reactionAxes || (axes === "east_north_up" && !frameMatches)) problems.push("wrong_reaction_axes");
    const components: { component: typeof COMPONENTS[number]; sourceUnit: string | null; value: number | null; unit: "N" | "N.m" }[] = [];
    for (const component of COMPONENTS) {
      const unit = component.startsWith("f") ? "N" : "N.m";
      const supplied = values[component], n = as(supplied, unit);
      if (n === null) problems.push(`${supplied ? "wrong_unit" : "missing"}:${component}`);
      components.push({ component, sourceUnit: supplied?.unit ?? null, value: n, unit });
    }
    return { padId, anchorId: anchorId ?? null, row, axes, loadCase, components: problems.length ? null : components, problems };
  });
  const pads = selection.padIds.map((id) => {
    const pad = native.get(id);
    const point = pad ? { ...pad.position, z: pad.topZMm } : null;
    const modelMm = point && finitePoint(point) ? point : null;
    const missingLoadCases = selection.loadCases.filter((loadCase) => !reactions.some((row) => row.padId === id && row.loadCase === loadCase && !row.problems.length));
    return { id, levelId: pad?.levelId ?? null, modelMm, sharedMm: shared(modelMm), missingLoadCases,
      groundMissing: !ground.some(({ padId, problem }) => padId === id && !problem), anchorMissing: !anchors.some(({ padId, problem }) => padId === id && !problem) };
  });
  const unresolved = !frameMatches || pads.some(({ modelMm, missingLoadCases, groundMissing, anchorMissing }) => !modelMm || missingLoadCases.length || groundMissing || anchorMissing) ||
    anchors.some(({ problem }) => problem) || ground.some(({ problem }) => problem) || reactions.some(({ problems }) => problems.length) || lines.some(({ result }) => !result);
  return { schema: "foundation-source-review/v1", purpose: "reference_only", standing, basisDigest, unresolved,
    sourceDigest: selection.sourceDigest, modelId: model.modelId, revision: model.revision,
    frame: { matches: frameMatches, crsCode: site.crs?.crsCode ?? null, verticalDatum: site.crs?.verticalDatum ?? null }, pads, anchors, lines, ground, reactions };
}
