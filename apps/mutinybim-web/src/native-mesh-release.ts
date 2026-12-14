// SPDX-License-Identifier: Apache-2.0

import { buildFederationFrame, canonicalJson, CONTENT_DIGEST_RE, encodeFederationMesh, federationRegistrationSchema, isFederationDate,
  payloadDigest, prepareFederationMilestone, projectModelForAudience, utf8Bytes, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import { fixedNativeWallReference, nativeReferenceModelId } from "./native-reference";

const exactId = z.string().min(1).max(160).refine((value) => value === value.trim());
const pin = z.object({ sourceModelId: nativeReferenceModelId, versionId: exactId,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  elementIds: z.array(exactId).min(1).max(8).refine((ids) => new Set(ids).size === ids.length),
}).strict();

export const nativeMeshReleaseRequest = z.object({
  destination: pin, linked: pin, registration: federationRegistrationSchema,
  reviewedOn: z.string().refine(isFederationDate),
  attachmentId: z.string().regex(CONTENT_DIGEST_RE).optional(),
  format: z.enum(["glb", "obj", "stl"]).optional(),
  expectedDigest: z.string().regex(CONTENT_DIGEST_RE).optional(),
}).strict().refine(({ destination, linked }) => destination.sourceModelId !== linked.sourceModelId);

export type NativeMeshReleaseRequest = z.infer<typeof nativeMeshReleaseRequest>;

/** Prepare only the selected native walls on two already admitted, exact saved snapshots. No file is persisted. */
export function prepareNativeMeshRelease(request: NativeMeshReleaseRequest, destination: ModelState, linked: ModelState) {
  const { expectedDigest: _expected, ...scope } = request;
  const entries = [{ id: "destination", pin: scope.destination, model: destination }, { id: "linked", pin: scope.linked, model: linked }];
  if (entries.some(({ pin, model }) => model.modelId !== pin.sourceModelId || model.revision !== pin.revision
    || pin.elementIds.some((id) => !Object.hasOwn(model.elements, id) || !fixedNativeWallReference(model.elements[id])))) return null;
  const inputs = new Map(entries.map(({ id, model }) => {
    // A downloaded artifact can leave the host even when its immediate recipient owns both copies.
    const projected = projectModelForAudience(model);
    return [id, { model: projected, bytes: utf8Bytes(canonicalJson(projected)) }];
  }));
  const sources = entries.map(({ id, pin }) => ({ id, modelId: pin.sourceModelId, revision: pin.revision,
    discipline: id, contentSha256: payloadDigest(inputs.get(id)!.bytes).slice("sha256:".length),
    registration: id === "linked" ? scope.registration : { coordinateSetupId: scope.registration.coordinateSetupId,
      translationMm: [0, 0, 0], rotationDeg: 0 },
  }));
  const members = entries.flatMap(({ id, pin }) => pin.elementIds.map((elementId, index) => ({
    id: `${id}-${index + 1}`, sourceId: id, elementId, state: "linked",
  })));
  const milestone = prepareFederationMilestone({ projectId: "private-native-mesh", frameId: "exact-wall-selection", milestoneId: "one-owner-release",
    reviewedOn: scope.reviewedOn, sources, members, activities: [], observations: [],
  });
  const frame = buildFederationFrame(milestone, scope.reviewedOn, "coordination", {
    bytesFor: (source) => inputs.get(source.id)?.bytes,
    modelFrom: (_bytes, source) => inputs.get(source.id)!.model,
  });
  if (frame.rows.some((row) => row.geometry !== "included")) return null;
  const { bytes, mime, unit, upAxis, format } = encodeFederationMesh(frame, request.format ?? "glb");
  const meshDigest = payloadDigest(bytes);
  return { bytes, mime, format, receipt: { unit, upAxis, encoding: format, attachmentId: request.attachmentId ?? null, format: "mutiny-private-native-mesh/v1", meshDigest, destinationRevision: destination.revision,
    linkedRevision: linked.revision, walls: members.length, boundsMm: frame.scene.boundsMm,
    digest: payloadDigest(utf8Bytes(canonicalJson({ scope, meshDigest }))),
  } };
}
