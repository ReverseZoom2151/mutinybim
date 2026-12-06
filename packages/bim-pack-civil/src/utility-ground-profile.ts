// SPDX-License-Identifier: Apache-2.0
import { pipeDims, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { END_INVERT_KEY, evaluateRunCoverDepth, OUTER_DIAMETER_KEY, START_INVERT_KEY, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { GRADING_SURFACE_KIND, gradingSurfaceQuery } from "./surfaces";

const id = z.string().min(1).max(200);
const schema = z.strictObject({ surfaceId: id, segmentIds: z.array(id).min(1).max(16),
  spacingMm: z.number().finite().min(50).max(100_000), verticalUncertaintyMm: z.number().finite().nonnegative().max(100_000).optional() });
const maximumSamples = 512;

function finite(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }

function envelope(segment: RunSegment): { outerDiameterMm: number; source: "recorded_outer_envelope" | "pipe_dimension_table" } | null {
  const override = segment.values?.[OUTER_DIAMETER_KEY];
  if (finite(override) && override > 0) return { outerDiameterMm: override, source: "recorded_outer_envelope" };
  if (segment.values && Object.hasOwn(segment.values, OUTER_DIAMETER_KEY)) return null;
  if (segment.size.shape !== "pipe") return null;
  const size = pipeDims(segment.size);
  return size.listed && finite(size.odMm) && size.odMm > 0 ? { outerDiameterMm: size.odMm, source: "pipe_dimension_table" } : null;
}

/** Survey/model values only. Sampled coverage is not continuous proof or a minimum-cover decision. */
export function utilityGroundProfile(model: ModelState, input: unknown) {
    const checked = schema.safeParse(input);
    if (!checked.success || new Set(checked.data.segmentIds).size !== checked.data.segmentIds.length) {
      throw new Error("Choose one native grading surface, 1–16 distinct pipe segments and a sampling spacing of 50–100,000 mm.");
    }
    const spec = checked.data;
    const get = (key: string) => Object.hasOwn(model.elements, key) ? model.elements[key] : undefined;
    const surface = get(spec.surfaceId);
    const source = surface && String(surface.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(surface) : null;
    if (!source || !surface) throw new Error("Read the exact selected native grading surface and its triangles; no other surface is substituted.");
    const target = spec.segmentIds.map((id) => {
      const segment = get(id);
      const fail = (reason: string) => ({ id, reason, info: null });
      if (segment?.kind !== "run_segment" || segment.domain !== "pipe" || segment.flex) return fail("straight_native_pipe_not_read");
      const level = get(segment.levelId);
      if (level?.kind !== "level" || !finite(level.elevationMm)) return fail("pipe_level_not_read");
      const size = envelope(segment);
      if (!size) return fail("outer_diameter_not_known");
      const coords = [segment.end.x, segment.end.y, segment.end.z, segment.start.x, segment.start.y, segment.start.z];
      const length = Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);
      if (!coords.every(finite) || !finite(length) || length <= 1e-6) return fail("no_finite_horizontal_profile");
      const recorded = segment.values && (Object.hasOwn(segment.values, START_INVERT_KEY) || Object.hasOwn(segment.values, END_INVERT_KEY));
      if (recorded && (!finite(segment.values?.[START_INVERT_KEY]) || !finite(segment.values?.[END_INVERT_KEY]))) return fail("incomplete_recorded_invert_pair");
      return { id, reason: null, info: { segment, level, size, recorded, requestedSamples: Math.ceil(length / spec.spacingMm) + 1 } };
    });
    if (target.reduce((sum, { info }) => sum + (info?.requestedSamples ?? 0), 0) > maximumSamples) {
      throw new Error("The requested profile exceeds 512 stations. Select fewer pipes or increase the sampling spacing.");
    }
    const uncertainty = spec.verticalUncertaintyMm ?? null;
    const segments = target.map(({ id, reason, info }) => {
      if (!info) return { id, state: "not_read", reason, samples: [] };
      const { segment, level, size, recorded } = info;
      const evaluated = evaluateRunCoverDepth(segment, source.elevationAt, { sampleStepMm: spec.spacingMm, levelElevationMm: level.elevationMm,
        outerDiameterMm: size.outerDiameterMm });
      const samples = evaluated.samples.map((row) => {
        const slope = row.surfaceElevationMm === null ? null : source.slopeAt?.(row.pointMm.x, row.pointMm.y);
        return { stationMm: row.stationMm, pointMm: row.pointMm, groundElevationMm: row.surfaceElevationMm, invertElevationMm: row.invertElevationMm,
          crownElevationMm: row.crownElevationMm, coverMm: row.coverMm, terrainGradientPct: slope && finite(slope.magnitude * 100) ? slope.magnitude * 100 : null,
          coverUncertaintyMm: row.coverMm === null || uncertainty === null ? null : { low: row.coverMm - uncertainty, high: row.coverMm + uncertainty } };
      });
      const missingStationsMm = samples.filter(({ groundElevationMm }) => groundElevationMm === null).map(({ stationMm }) => stationMm);
      return { id, state: missingStationsMm.length === samples.length ? "no_ground_samples" : missingStationsMm.length ? "partial_ground_samples" : "all_sampled_points_have_ground",
        segmentVersion: segment.version, levelId: level.id, levelVersion: level.version, lengthMm: evaluated.lengthMm, outerDiameterMm: size.outerDiameterMm, diameterBasis: size.source,
        invertBasis: recorded ? "recorded_invert_pair" : "native_centerline_and_outer_diameter", samples,
        coverage: { known: samples.length - missingStationsMm.length, requested: samples.length, missingStationsMm } };
    });
    return { schema: "civil.utility-ground-profile/v1", purpose: "sampled_reference_only", baseModelRevision: model.revision,
      surfaceId: surface.id, surfaceVersion: surface.version, spacingMm: spec.spacingMm, verticalUncertaintyMm: uncertainty, segments };
}

export const CIVIL_UTILITY_GROUND_PROFILE_READ: PackReadDef = {
  id: "civil.utility_ground_profile",
  label: "Sample a selected grading surface above named utility pipes, including gaps and uncertainty",
  run: utilityGroundProfile,
};
