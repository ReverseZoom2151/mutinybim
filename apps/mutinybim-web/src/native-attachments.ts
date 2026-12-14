// SPDX-License-Identifier: Apache-2.0
import type { ObjectStore } from "@permitzip/bim-object-store";
import { CONTENT_DIGEST_RE, canonicalJson, payloadDigest, utf8Bytes } from "@permitzip/bim-kernel";
import { z } from "zod";
import { nativeReferenceRequest, type NativeReferenceRequest } from "./native-reference";

const token = z.string().regex(CONTENT_DIGEST_RE);
const lookup = z.object({ destinationModelId: z.string().min(1).max(129), attachmentId: token }).strict();
export const attachmentAction = z.union([
  z.object({ action: z.literal("attach"), selection: nativeReferenceRequest }).strict(),
  lookup.extend({ action: z.literal("reopen") }).strict(),
  lookup.extend({ action: z.literal("repin"), versionId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), expectedDigest: token }).strict(),
]);

// Immutable pins. Re-pinning makes another addressed record, never a mutable
// "latest" pointer. No model snapshot, source history, ACL or geometry is copied.
const key = (id: string) => `pins/${token.parse(id).replace(":", "-")}.json`;
const bytes = (request: NativeReferenceRequest) =>
  utf8Bytes(canonicalJson({ format: "saved-native-selection/v1", request }));

export function nativeAttachmentStore(store: ObjectStore) {
  async function load(destination: string, id: string) {
    const result = await store.getBytes(key(id), { maxBytes: 32 * 1024 });
    if (!result.ok || !result.value || payloadDigest(result.value) !== id) return null;
    const parsed = nativeReferenceRequest.safeParse(JSON.parse(new TextDecoder().decode(result.value)).request);
    if (!parsed.success || parsed.data.destinationModelId !== destination || !parsed.data.expectedDigest ||
        payloadDigest(bytes(parsed.data)) !== id) return null;
    return parsed.data;
  }
  async function save(request: NativeReferenceRequest) {
    if (!request.expectedDigest) return null;
    const data = bytes(request);
    if (data.length > 32 * 1024) return null;
    const id = payloadDigest(data);
    const stored = await store.put(key(id), data, { ifAbsent: true, contentType: "application/json" });
    if (!stored.ok || !await load(request.destinationModelId, id)) return null;
    return id;
  }
  return { load, save };
}
