// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, contentDigestOfSync, organizationOf, utf8Bytes, type ContentDigest, type ModelState, type SheetScene } from "@permitzip/bim-kernel";

/** Which note, run or markup drew a mark. The PDF writer doesn't print these, so recreating an item as it was isn't a change. */
const OWNER_KEYS: ReadonlySet<string> = new Set(["itemId", "noteId", "markupId"]);
/** Only choose where crossing runs break, which a sheet scene has already drawn. */
const CROSSING_KEYS: ReadonlySet<string> = new Set(["runGroup", "runElevationMm"]);

function printedFields(value: object, crossingsBroken: boolean): object {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !OWNER_KEYS.has(key) && !(crossingsBroken && CROSSING_KEYS.has(key))));
}

/** `sha384:` of what a sheet scene prints, leaving out the model revision and what only the editor reads. */
export function printSceneHash(scene: SheetScene, blackOnly = false): ContentDigest {
  const broken = scene.crossingsBroken === true;
  const printed = {
    paper: scene.paper,
    blackOnly,
    crossingsBroken: broken,
    clipRegions: scene.clipRegions ?? {},
    primitives: scene.primitives.map((p) => printedFields(p, broken)),
    textBlocks: (scene.textBlocks ?? []).map((b) => printedFields(b, broken)),
    // A picture with its own address prints from that; its file id then only repeats the item's id.
    images: (scene.images ?? []).map(({ name: _name, fileId, ...image }) => ({ ...printedFields(image, broken), ...(image.uri === undefined ? { fileId } : {}) })),
    details: scene.details,
    fonts: scene.fonts ?? [],
    codeSlot: scene.codeSlot ?? null,
  };
  return contentDigestOfSync(utf8Bytes(canonicalJson(printed)), "sha384");
}

/** The print hash of a sheet drawn from `model`, in colour or black only as its project prints. */
export function sheetPrintHash(model: ModelState, scene: SheetScene): ContentDigest {
  return printSceneHash(scene, organizationOf(model).printBlackOnly);
}
