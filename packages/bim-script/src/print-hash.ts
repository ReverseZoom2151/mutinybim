import { canonicalJson, sha256HexOf, type buildSheetSceneFor } from "@permitzip/bim-kernel";

/** Hash the render inputs, excluding model revision and editor selection bounds. */
export function printSceneHash(scene: ReturnType<typeof buildSheetSceneFor>): string {
  const printed = { clipRegions: scene.clipRegions ?? {}, crossingsBroken: scene.crossingsBroken ?? false, codeSlot: scene.codeSlot ?? null, paper: scene.paper, primitives: scene.primitives, textBlocks: scene.textBlocks ?? [], images: scene.images ?? [], fonts: scene.fonts ?? [] };
  return `sha256:${sha256HexOf(canonicalJson(printed))}`;
}
