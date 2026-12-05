// SPDX-License-Identifier: Apache-2.0
import { KIND_UNITS, convert } from "@permitzip/bim-units";
import { z } from "zod";
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { FederationError, isFederationDate, readFederationMilestone, verifyFederationArtifactBytes } from "./federation";

const token = z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const coord = z.number().finite().min(-1e8).max(1e8);
const point = z.tuple([coord, coord, coord]);
const pixel = z.number().finite().min(0).max(40_000);
const dimension = pixel.int().min(2);
const tolerance = z.object({ value: z.number().finite().positive(), unit: z.enum(KIND_UNITS.length) }).strict();
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const artifact = z.object({ id: token, revision: token, sha256: digest }).strict();

const photos = z.object({
  kind: z.literal("photo"), format: z.enum(["png", "jpeg"]), cameraCalibrationRef: token,
  image: z.object({ widthPx: dimension, heightPx: dimension,
    focalXPx: z.number().finite().positive().max(100_000), focalYPx: z.number().finite().positive().max(100_000),
    principalXPx: pixel, principalYPx: pixel }).strict(),
  pose: z.object({ eyeMm: point, lookAtMm: point, up: point }).strict(),
  maximumResidualPx: z.number().finite().positive().max(64),
  controls: z.array(z.object({ id: token, modelMm: point, imagePx: z.tuple([pixel, pixel]) }).strict()).min(4).max(32),
}).strict();
const scans = z.object({
  kind: z.literal("scan"), format: z.enum(["ply-ascii", "xyz"]),
  sourceUnit: z.enum(KIND_UNITS.length), maximumResidual: tolerance,
  controls: z.array(z.object({ id: token, vertexIndex: z.number().int().min(0).max(1_000_000), source: point, modelMm: point }).strict()).min(4).max(32),
}).strict();

const planSchema = z.object({
  id: token, frameId: token, coordinateSetupId: token, memberId: token,
  observedOn: z.string().refine(isFederationDate, "Use a real calendar date."), artifact,
  registration: z.discriminatedUnion("kind", [photos, scans]),
}).strict();

export type FieldCapturePlan = z.infer<typeof planSchema>;
type Photo = z.infer<typeof photos>;
type Scan = z.infer<typeof scans>;
type V3 = readonly [number, number, number];
type Frame = readonly [V3, V3, V3];
interface ScanAccuracy {
  readonly kind: "scan";
  readonly sourceOriginMm: V3;
  readonly modelOriginMm: V3;
  readonly sourceAxes: Frame;
  readonly modelAxes: Frame;
  readonly maximumResidualMm: number;
  readonly measuredMaximumMm: number;
  readonly controls: readonly { readonly id: string; readonly distanceMm: number; readonly usedForFit: boolean }[];
  readonly withinTolerance: boolean;
}
interface PhotoAccuracy {
  readonly kind: "photo";
  readonly cameraAxes: Frame;
  readonly maximumResidualPx: number;
  readonly measuredMaximumPx: number;
  readonly controls: readonly { readonly id: string; readonly distancePx: number }[];
  readonly withinTolerance: boolean;
}

export interface FieldCaptureCandidate {
  readonly format: "mutiny-field-capture/v1";
  readonly milestoneSha256: string;
  readonly sourceRevision: number;
  readonly sourceSha256: string;
  readonly plan: FieldCapturePlan;
  readonly accuracy: PhotoAccuracy | ScanAccuracy;
  readonly sha256: string;
}

export interface ReviewedFieldCapture {
  readonly format: "mutiny-reviewed-field-capture/v1";
  readonly candidate: FieldCaptureCandidate;
  readonly reviewRef: string;
  readonly sha256: string;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const zero = (value: number) => value === 0 ? 0 : value;
const cross = (a: V3, b: V3): V3 => [zero(a[1] * b[2] - a[2] * b[1]), zero(a[2] * b[0] - a[0] * b[2]), zero(a[0] * b[1] - a[1] * b[0])];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scaled = (v: V3, k: number): V3 => [v[0] * k, v[1] * k, v[2] * k];
const len = (v: V3) => Math.hypot(...v);
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
function normalized(v: V3, message: string): V3 {
  const norm = len(v);
  if (!Number.isFinite(norm) || norm <= 1e-8) throw new FederationError(message);
  return scaled(v, 1 / norm);
}

function validControls(ids: readonly string[], label: string): void {
  if (new Set(ids).size !== ids.length) throw new FederationError(`Use distinct ${label} for all capture controls.`);
}

function photoAccuracy(registration: Photo): PhotoAccuracy {
  const { image, pose, controls, maximumResidualPx } = registration;
  if (image.principalXPx >= image.widthPx || image.principalYPx >= image.heightPx) throw new FederationError("Choose a camera with a principal point inside the original photo.");
  validControls(controls.map(({ id }) => id), "control IDs");
  validControls(controls.map(({ imagePx }) => JSON.stringify(imagePx)), "image points");
  const [a, b, ...rest] = controls.map(({ imagePx }) => imagePx);
  if (!a || !b || !rest.some((p) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) > 1)) {
    throw new FederationError("Spread photo control points across the image rather than along one line.");
  }
  const forward = normalized(sub(pose.lookAtMm, pose.eyeMm), "The camera needs a look direction.");
  const right = normalized(cross(forward, pose.up), "The camera up direction cannot be parallel to its line of sight.");
  const up = cross(right, forward);
  const rows = controls.map(({ id, modelMm, imagePx }) => {
    const ray = sub(modelMm, pose.eyeMm), depth = dot(ray, forward);
    if (depth <= 0 || imagePx[0] >= image.widthPx || imagePx[1] >= image.heightPx) throw new FederationError(`Photo control ${id} is behind the camera or outside the image.`);
    const projectedX = image.principalXPx + image.focalXPx * dot(ray, right) / depth;
    const projectedY = image.principalYPx - image.focalYPx * dot(ray, up) / depth;
    return { id, distancePx: Math.hypot(projectedX - imagePx[0], projectedY - imagePx[1]) };
  });
  const measuredMaximumPx = Math.max(...rows.map((row) => row.distancePx));
  if (!Number.isFinite(measuredMaximumPx)) throw new FederationError("The supplied camera and controls cannot be measured.");
  return { kind: "photo", cameraAxes: [right, up, forward], maximumResidualPx, measuredMaximumPx, controls: rows, withinTolerance: measuredMaximumPx <= maximumResidualPx };
}

function axes(a: V3, b: V3, c: V3): Frame {
  const x = normalized(sub(b, a), "The first two scan controls need different positions.");
  const z = normalized(cross(x, sub(c, a)), "The first three scan controls cannot lie on a line.");
  return [x, cross(z, x), z];
}

function scanAccuracy(registration: Scan): ScanAccuracy {
  const { controls, sourceUnit, maximumResidual } = registration;
  validControls(controls.map(({ id }) => id), "control IDs");
  validControls(controls.map(({ vertexIndex }) => String(vertexIndex)), "scan vertices");
  const maximumResidualMm = convert(maximumResidual.value, maximumResidual.unit, "mm");
  if (!Number.isFinite(maximumResidualMm) || maximumResidualMm <= 0 || maximumResidualMm > 1_000) throw new FederationError("Set a positive scan review tolerance up to one metre.");
  const factor = convert(1, sourceUnit, "mm");
  const points = controls.map(({ source, modelMm, id }) => ({ id, modelMm, sourceMm: scaled(source, factor) }));
  const [a, b, c, ...checks] = points;
  const [sa, wa] = [a!.sourceMm, a!.modelMm];
  const sourceAxes = axes(sa, b!.sourceMm, c!.sourceMm), modelAxes = axes(wa, b!.modelMm, c!.modelMm);
  if (!checks.some((p) => Math.abs(dot(sub(p.sourceMm, sa), sourceAxes[2])) > 1 && Math.abs(dot(sub(p.modelMm, wa), modelAxes[2])) > 1)) {
    throw new FederationError("Add a separate scan control outside the plane of the three alignment points.");
  }
  const residuals = points.map(({ id, sourceMm, modelMm }, i) => {
    const delta = sub(sourceMm, sa);
    const projected = sourceAxes.reduce<V3>((acc, axis, j) => add(acc, scaled(modelAxes[j]!, dot(delta, axis))), wa);
    return { id, distanceMm: len(sub(projected, modelMm)), usedForFit: i < 3 };
  });
  const measuredMaximumMm = Math.max(...residuals.map((row) => row.distanceMm));
  if (!Number.isFinite(measuredMaximumMm)) throw new FederationError("The supplied scan controls cannot be measured.");
  return { kind: "scan", sourceOriginMm: sa, modelOriginMm: wa, sourceAxes, modelAxes, maximumResidualMm, measuredMaximumMm, controls: residuals,
    withinTolerance: measuredMaximumMm <= maximumResidualMm };
}

/** Prepare registration evidence, never geometry, from an existing exact field observation. */
export function prepareFieldCapture(milestoneInput: unknown, planInput: unknown): FieldCaptureCandidate {
  const milestone = readFederationMilestone(milestoneInput), plan = planSchema.parse(planInput);
  if (plan.frameId !== milestone.plan.frameId) throw new FederationError("Use the same reviewed federation frame as the observation.");
  const member = milestone.plan.members.find(({ id }) => id === plan.memberId);
  const source = member && milestone.plan.sources.find(({ id }) => id === member.sourceId);
  const field = milestone.plan.observations.find((row) => row.memberId === plan.memberId && row.date === plan.observedOn)?.fieldEvidence;
  if (!source || member?.state !== "reviewed" || source.registration.coordinateSetupId !== plan.coordinateSetupId || !field || !field.reviewRef ||
    field.fidelity !== "reviewed" || field.completeness !== "complete" || field.subject.sourceRevision !== source.revision ||
    field.subject.sourceSha256 !== source.contentSha256) throw new FederationError("Choose a current, complete, reviewed field observation in the same coordinate setup.");
  if (field.artifact.id !== plan.artifact.id || field.artifact.revision !== plan.artifact.revision || field.artifact.sha256 !== plan.artifact.sha256) {
    throw new FederationError("The capture does not match the pinned original observation artifact.");
  }
  const accuracy = plan.registration.kind === "photo" ? photoAccuracy(plan.registration) : scanAccuracy(plan.registration);
  const body = { format: "mutiny-field-capture/v1" as const, milestoneSha256: milestone.sha256, sourceRevision: source.revision,
    sourceSha256: source.contentSha256, plan, accuracy };
  return { ...body, sha256: sha256HexOf(canonicalize(body)) };
}

function photoDimensions(bytes: Uint8Array, format: Photo["format"]): readonly [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "png" && bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) return [view.getUint32(16), view.getUint32(20)];
  if (format === "jpeg" && bytes.length >= 4 && view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 4 <= bytes.length;) {
      if (bytes[i++] !== 0xff) break;
      while (i < bytes.length && bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === undefined || marker === 0xda || marker === 0xd9 || i + 2 > bytes.length) break;
      const size = view.getUint16(i);
      if (size < 2 || i + size > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) return [view.getUint16(i + 5), view.getUint16(i + 3)];
      i += size;
    }
  }
  throw new FederationError("The original photo is not a supported PNG or JPEG with a readable image header.");
}

function readScanControls(bytes: Uint8Array, registration: Scan): void {
  let document: string;
  try { document = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new FederationError("Choose a bounded text XYZ or ASCII PLY scan file."); }
  const rows = document.split(/\r?\n/);
  let start = 0;
  let columns = [0, 1, 2], count = 0;
  if (registration.format === "ply-ascii") {
    if (rows[0] !== "ply" || rows[1] !== "format ascii 1.0") throw new FederationError("Only ASCII PLY 1.0 scan vertices can be checked here.");
    const properties: string[] = [];
    for (let i = 2; i < Math.min(rows.length, 256); i++) {
      const line = rows[i]!.trim();
      if (line === "end_header") { start = i + 1; break; }
      if (/^element\s/.test(line)) {
        const found = /^element vertex (\d+)$/.exec(line);
        if (!found || count !== 0) throw new FederationError("Use a point-only ASCII PLY for registration evidence.");
        count = Number(found[1]);
      }
      if (/^property\s/.test(line)) {
        const property = /^property (?:char|uchar|short|ushort|int|uint|float|double|int8|uint8|int16|uint16|int32|uint32|float32|float64) ([a-z0-9_]+)$/i.exec(line);
        if (!count || !property || properties.includes(property[1]!)) throw new FederationError("The PLY vertex property list cannot be read.");
        properties.push(property[1]!);
      }
    }
    columns = ["x", "y", "z"].map((name) => properties.indexOf(name));
    if (!start || !count || count > 1_000_000 || columns.some((column) => column < 0) || rows.length < start + count) {
      throw new FederationError("The PLY vertex count or x, y and z columns do not match its saved file.");
    }
  } else {
    while (rows.length > 0 && rows.at(-1)?.trim() === "") rows.pop();
    count = rows.length;
    if (!count || count > 1_000_000) throw new FederationError("Use a bounded XYZ scan with one point per line.");
  }
  for (const control of registration.controls) {
    const raw = control.vertexIndex < count ? rows[start + control.vertexIndex]?.trim().split(/\s+/) : undefined;
    if (!raw || (registration.format === "xyz" && raw.length !== 3) || columns.some((k, i) => !decimal.test(raw[k] ?? "") || Number(raw[k]) !== control.source[i])) {
      throw new FederationError(`Scan control ${control.id} does not match its exact source vertex.`);
    }
  }
}

/** A separate reviewed attachment. No capture bytes, local paths, or editable model records are returned. */
export function confirmFieldCapture(milestone: unknown, plan: unknown, approval: { readonly reviewRef: string; readonly expectedSha256: string }, bytes: Uint8Array): ReviewedFieldCapture {
  const candidate = prepareFieldCapture(milestone, plan);
  if (candidate.sha256 !== approval.expectedSha256) throw new FederationError("The capture inputs changed. Review the current registration again.");
  if (!candidate.accuracy.withinTolerance) throw new FederationError("The controls exceed the stated tolerance. Correct the registration and review it again.");
  const reviewRef = z.string().trim().min(1).max(160).parse(approval.reviewRef);
  const verified = verifyFederationArtifactBytes([bytes]);
  if (!verified.digests.includes(candidate.plan.artifact.sha256)) throw new FederationError("The selected bytes do not match the original capture digest.");
  const registration = candidate.plan.registration;
  if (registration.kind === "photo") {
    const [width, height] = photoDimensions(bytes, registration.format);
    if (width !== registration.image.widthPx || height !== registration.image.heightPx) throw new FederationError("The original photo dimensions do not match the reviewed camera registration.");
  } else readScanControls(bytes, registration);
  const body = { format: "mutiny-reviewed-field-capture/v1" as const, candidate, reviewRef };
  return { ...body, sha256: sha256HexOf(canonicalize(body)) };
}
