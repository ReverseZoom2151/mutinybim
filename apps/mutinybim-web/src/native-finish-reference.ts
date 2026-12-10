// SPDX-License-Identifier: Apache-2.0

import { canonicalJson, elementValueSource, MATERIAL_ID_KEY, MATERIAL_LAYER_SET_KEY, payloadDigest, readMaterialLayerSet,
  utf8Bytes, type BimElement } from "@permitzip/bim-kernel";
import { z } from "zod";
import { nativeReferenceRequest } from "./native-reference";

const text = z.string().trim().min(1).max(160);
const catalogueSchema = z.object({ source: text, entry: z.object({ id: text, layers: z.array(z.object({
  materialId: text, thicknessMm: z.number().min(0).max(10_000), function: text.optional(),
}).strict()).min(1).max(32) }).strict() }).strict();
export const nativeFinishReferenceRequest = nativeReferenceRequest.safeExtend({ catalogue: catalogueSchema.optional() });
export type NativeFinishReferenceRequest = z.infer<typeof nativeFinishReferenceRequest>;
export type FinishCatalogue = z.infer<typeof catalogueSchema>;

export function fixedNativeFinishReference(element: BimElement | null | undefined) {
  if (element?.kind !== "component" || element.category !== "floor_finish" || element.provenance?.linkedCopy ||
    ("deleted" in element && element.deleted) || element.placement?.kind !== "point") return null;
  return { element, levelId: element.placement.levelId, typeId: element.typeId };
}

const live = (element: BimElement | null | undefined) => !!element && !("deleted" in element && element.deleted);

/** Project only explicitly named native finish facts. The caller must independently admit both exact copies. */
export function projectNativeFinishReference(id: string, element: BimElement | null | undefined,
  supporting: Readonly<Record<string, BimElement | null>>, catalogue?: FinishCatalogue) {
  const finish = fixedNativeFinishReference(element);
  const unavailable = { id, state: "unavailable" as const };
  if (!finish || finish.element.id !== id) return unavailable;
  const level = supporting[finish.levelId];
  if (level?.kind !== "level" || !live(level)) return unavailable;
  const type = finish.typeId === undefined ? undefined : supporting[finish.typeId];
  const validType = type && live(type) && (type.kind === "part_type" || (type.kind === "element_type" && !type.provenance?.linkedCopy)) ? type : undefined;
  const typeElements = validType ? { [validType.id]: validType } : {};
  const value = (key: string) => {
    const ref = elementValueSource(typeElements, finish.element, key);
    return typeof ref.value === "string" && ref.value.length > 0 && ref.from !== null
      ? { state: "recorded" as const, from: ref.from, id: ref.value }
      : { state: "unavailable" as const };
  };
  const material = value(MATERIAL_ID_KEY), layerSet = value(MATERIAL_LAYER_SET_KEY);
  const parsed = catalogue ? readMaterialLayerSet(catalogue.entry) : null;
  const layers = layerSet.state === "recorded" && catalogue && parsed?.ok && parsed.set.id === layerSet.id
    ? { state: "matched_supplied_catalogue" as const, source: catalogue.source,
      rows: parsed.set.layers.map((row) => ({ materialId: row.materialId, thicknessMm: row.thicknessMm, ...(row.function === undefined ? {} : { function: row.function }) })),
      unknownFunctions: parsed.unknownFunctions }
    : { state: catalogue === undefined ? "not_supplied" as const : "unavailable" as const };
  return { id, state: "included" as const, kind: "floor_finish" as const, levelId: finish.levelId, material, layerSet, layers };
}

export function nativeFinishReferenceDigest(request: NativeFinishReferenceRequest, finishes: readonly ReturnType<typeof projectNativeFinishReference>[]) {
  const { destinationModelId, sourceModelId, versionId, revision } = request;
  return payloadDigest(utf8Bytes(canonicalJson({ format: "mutiny-native-finish-reference/v1",
    destinationModelId, sourceModelId, versionId, revision, finishes })));
}
