// SPDX-License-Identifier: Apache-2.0
import { pointInPolygon, signedPolygonArea } from "../drawing/polygon-clip";
import { areaOutlineProblem } from "../placement/area-holes";
import type { Vec2 } from "../types";

type Reference = { readonly state: "specified"; readonly basis: string } | { readonly state: "provisional"; readonly why: string };
type Axis = "x" | "y";
type RoofGrade = { readonly rise: number; readonly axis: Axis; readonly toward: "positive" | "negative" };
type RingVertex = { readonly x: string; readonly y: string };
export type AssetEnvelopeInput = {
  readonly id: string; readonly label: string; readonly outline: readonly RingVertex[]; readonly reference: Reference;
} & (
  { readonly surface: "floor"; readonly top: number; readonly thickness: number }
  | { readonly surface: "flat_cover"; readonly underside: number; readonly thickness: number }
  | { readonly surface: "shed_cover"; readonly underside: number; readonly thickness: number; readonly grade: RoofGrade }
  | { readonly surface: "multi_plane_cover"; readonly why: string }
);

type Height = { readonly bottomMm: number; readonly topMm: number };
type NativeEnvelope =
  { readonly kind: "floor"; readonly thicknessMm: number; readonly topMm: number }
  | { readonly kind: "cover"; readonly thicknessMm: number; readonly undersideMm: number; readonly plane: RoofGrade & { readonly startMm: number } | null };
export interface GeneratedAssetEnvelope {
  readonly id: string;
  readonly label: string;
  readonly surface: AssetEnvelopeInput["surface"];
  readonly outlineMm: readonly Vec2[];
  readonly planAreaMm2: number;
  readonly reference: Reference;
  readonly native: NativeEnvelope | null;
  readonly unavailable: "provisional" | "concave_cover" | "multi_plane_cover" | null;
  readonly detail?: string;
}

const EPS = 1e-7;
const rounded = (n: number) => Number(n.toFixed(7));

function concave(outline: readonly Vec2[]): boolean {
  const turns = new Set<number>();
  for (const [i, b] of outline.entries()) {
    const a = outline[(i + outline.length - 1) % outline.length]!, c = outline[(i + 1) % outline.length]!;
    const side = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (side !== 0) turns.add(Math.sign(side));
  }
  return turns.size > 1;
}

export function generateAssetEnvelope(assetId: string, input: AssetEnvelopeInput, lookup: (axis: Axis, id: string) => number,
  toMm: (value: number) => number): GeneratedAssetEnvelope {
  const outlineMm = input.outline.map((p) => ({ x: lookup("x", p.x), y: lookup("y", p.y) }));
  if (new Set(outlineMm.map(({ x, y }) => JSON.stringify([x, y]))).size !== outlineMm.length) {
    throw new Error(`Envelope ${input.id} repeats a grid corner. List each corner once, without the closing point.`);
  }
  const problem = areaOutlineProblem(outlineMm);
  if (problem) throw new Error(`Envelope ${input.id}: ${problem}.`);
  const common = { id: `${assetId}-envelope-${input.id}`, label: input.label, outlineMm,
    planAreaMm2: Math.abs(signedPolygonArea(outlineMm)), surface: input.surface, reference: input.reference };
  if (input.surface === "multi_plane_cover") {
    return { ...common, native: null, unavailable: "multi_plane_cover", detail: input.why };
  }
  if (input.reference.state === "provisional") {
    return { ...common, native: null, unavailable: "provisional", detail: input.reference.why };
  }
  const thicknessMm = toMm(input.thickness);
  if (!(thicknessMm > 0)) throw new Error(`Envelope ${input.id} has no representable thickness.`);
  if (input.surface === "floor") return { ...common, native: { kind: "floor", topMm: toMm(input.top), thicknessMm }, unavailable: null };
  if (concave(outlineMm)) {
    return { ...common, native: null, unavailable: "concave_cover",
      detail: "The native cover would fill the missing corner. Model the reviewed convex cover pieces separately." };
  }
  const grade = input.surface === "shed_cover" ? input.grade : null;
  const values = grade ? outlineMm.map((p) => p[grade.axis]) : [];
  const plane = grade ? { ...grade, startMm: grade.toward === "positive" ? Math.min(...values) : Math.max(...values) } : null;
  return { ...common, native: { kind: "cover", undersideMm: toMm(input.underside), thicknessMm, plane }, unavailable: null };
}

export function assetEnvelopeHeight(native: NativeEnvelope, p: Vec2): Height {
  if (native.kind === "floor") return { bottomMm: rounded(native.topMm - native.thicknessMm), topMm: native.topMm };
  const plane = native.plane;
  const riseMm = plane ? (p[plane.axis] - plane.startMm) * plane.rise * (plane.toward === "positive" ? 1 : -1) : 0;
  return { bottomMm: rounded(native.undersideMm + riseMm), topMm: rounded(native.undersideMm + riseMm + native.thicknessMm) };
}

export function assetEnvelopeSection(envelope: GeneratedAssetEnvelope, axis: Axis, stationMm: number) {
  const along = axis === "x" ? "y" : "x";
  const point = (at: number): Vec2 => axis === "x" ? { x: stationMm, y: at } : { x: at, y: stationMm };
  const stops: number[] = [];
  for (const [i, a] of envelope.outlineMm.entries()) {
    const b = envelope.outlineMm[(i + 1) % envelope.outlineMm.length]!;
    if (a[axis] === stationMm) stops.push(a[along]);
    if ((a[axis] < stationMm && stationMm < b[axis]) || (b[axis] < stationMm && stationMm < a[axis])) {
      stops.push(a[along] + (b[along] - a[along]) * (stationMm - a[axis]) / (b[axis] - a[axis]));
    }
  }
  const sorted = [...new Set(stops.map(rounded))].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!, b = sorted[i]!;
    if (b - a <= EPS || !pointInPolygon(point(a + (b - a) / 2), envelope.outlineMm, EPS)) continue;
    const prev = runs.at(-1);
    if (prev?.[1] === a) prev[1] = b;
    else runs.push([a, b]);
  }
  return runs.map(([a, b]) => ({ envelopeId: envelope.id, unavailable: envelope.unavailable,
    from: { alongMm: a, height: envelope.native ? assetEnvelopeHeight(envelope.native, point(a)) : null },
    to: { alongMm: b, height: envelope.native ? assetEnvelopeHeight(envelope.native, point(b)) : null },
  }));
}
