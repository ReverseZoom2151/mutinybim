// SPDX-License-Identifier: Apache-2.0

import { CONTENT_DIGEST_RE, canonicalJson, parseBranchModelId, payloadDigest, utf8Bytes, type NativeWallReference } from "@permitzip/bim-kernel";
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

export { fixedNativeWallReference, projectNativeWallReference, type NativeWallReference } from "@permitzip/bim-kernel";

export function nativeReferenceDigest(request: NativeReferenceRequest, walls: readonly NativeWallReference[]): string {
  const { destinationModelId, sourceModelId, versionId, revision } = request;
  return payloadDigest(utf8Bytes(canonicalJson({
    format: "mutiny-native-wall-reference/v1", destinationModelId, sourceModelId, versionId, revision, walls,
  })));
}
