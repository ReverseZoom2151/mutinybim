// SPDX-License-Identifier: Apache-2.0

import { CONTENT_DIGEST_RE, canonicalJson, parseBranchModelId, payloadDigest, utf8Bytes, type BimElement } from "@permitzip/bim-kernel";
import { z } from "zod";

const rootId = /^[a-z0-9-]{8,64}$/;
export const nativeReferenceModelId = z.string().max(129).refine((id) => {
  const branch = parseBranchModelId(id);
  return rootId.test(branch?.baseModelId ?? id) && !(branch?.baseModelId ?? id).startsWith("lk-");
});
const exactId = z.string().min(1).max(160).refine((value) => value === value.trim());

export const nativeReferenceRequest = z.object({
  destinationModelId: nativeReferenceModelId,
  sourceModelId: nativeReferenceModelId,
  versionId: exactId,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  elementIds: z.array(exactId).min(1).max(8).refine((ids) => new Set(ids).size === ids.length),
  expectedDigest: z.string().regex(CONTENT_DIGEST_RE).optional(),
}).strict().refine((input) => input.destinationModelId !== input.sourceModelId);

export type NativeReferenceRequest = z.infer<typeof nativeReferenceRequest>;
export type NativeReferenceSelection = Pick<NativeReferenceRequest, "sourceModelId" | "versionId" | "revision" | "elementIds">;

type Point = { readonly x: number; readonly y: number; readonly z: number };
export type NativeWallReference =
  | { readonly id: string; readonly state: "included"; readonly geometry: "wall_axis"; readonly fromMm: Point; readonly toMm: Point;
      readonly heightMm: number; readonly thicknessMm: number }
  | { readonly id: string; readonly state: "unavailable" };

export function fixedNativeWallReference(element: BimElement | null | undefined) {
  if (element?.kind !== "wall" || element.provenance?.linkedCopy || element.bodyProfile || ("deleted" in element && element.deleted)) return null;
  const placement = element.placement;
  if (placement?.kind !== "line" || placement.startOffsetMm !== placement.endOffsetMm || placement.lateral !== "center" ||
      placement.vertical !== "bottom" || placement.rollDeg || placement.baseSurface || placement.topSurface ||
      placement.topLevelId || placement.topOffsetMm !== undefined) return null;
  if (!(element.height > 0) || !(element.thickness > 0) ||
      ![placement.start.x, placement.start.y, placement.end.x, placement.end.y, placement.startOffsetMm, element.height, element.thickness].every(Number.isFinite) ||
      (placement.start.x === placement.end.x && placement.start.y === placement.end.y)) return null;
  return { placement, heightMm: element.height, thicknessMm: element.thickness };
}

/** Return only an exact selected fixed native wall axis. Never return the stored record or its attached metadata. */
export function projectNativeWallReference(id: string, element: BimElement | null | undefined,
  levels: Readonly<Record<string, BimElement | null>>): NativeWallReference {
  const wall = fixedNativeWallReference(element);
  if (!wall || element?.id !== id) return { id, state: "unavailable" };
  const level = levels[wall.placement.levelId];
  if (level?.kind !== "level" || ("deleted" in level && level.deleted)) return { id, state: "unavailable" };
  const base = level.elevationMm + wall.placement.startOffsetMm;
  if (!Number.isFinite(base)) return { id, state: "unavailable" };
  const { start, end } = wall.placement;
  return { id, state: "included", geometry: "wall_axis",
    fromMm: { x: start.x, y: start.y, z: base }, toMm: { x: end.x, y: end.y, z: base },
    heightMm: wall.heightMm, thicknessMm: wall.thicknessMm };
}

export function nativeReferenceDigest(request: NativeReferenceRequest, walls: readonly NativeWallReference[]): string {
  const { destinationModelId, sourceModelId, versionId, revision } = request;
  return payloadDigest(utf8Bytes(canonicalJson({
    format: "mutiny-native-wall-reference/v1", destinationModelId, sourceModelId, versionId, revision, walls,
  })));
}
