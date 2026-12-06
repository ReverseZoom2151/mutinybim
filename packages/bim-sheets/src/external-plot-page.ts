// SPDX-License-Identifier: Apache-2.0
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from "pdf-lib";

export const pdfPointsToMm = (points: number): number => points * 25.4 / 72;

export interface RequiredPlotPdfDeclarations {
  readonly fontNames: readonly string[];
  readonly optionalContentGroups: readonly string[];
}

const MAX_DECLARATIONS = 512;
const key = (name: string) => PDFName.of(name);

type ObservedNames = { readonly complete: boolean; readonly names: ReadonlyMap<string, number> };

/** Prepare read-only page metadata from the same PDF parse. PDF.js supplies effective orientation. */
export async function readReceivedPlotPages(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  function mediaBox(page: number, userUnit: number, rotation: number) {
    const actual = pdf.getPage(page - 1).getMediaBox();
    const turn = rotation % 180 !== 0;
    return {
      widthMm: pdfPointsToMm((turn ? actual.height : actual.width) * userUnit),
      heightMm: pdfPointsToMm((turn ? actual.width : actual.height) * userUnit),
    };
  }
  function declarations(page: number, required: RequiredPlotPdfDeclarations) {
    function inspect(kind: "font" | "optional_content_group"): ObservedNames {
      const names = new Map<string, number>();
      let complete = true;
      try {
        const node = pdf.getPage(page - 1).node;
        const resources = node.getInheritableAttribute(key("Resources"));
        if (!resources) return { complete, names };
        const dict = pdf.context.lookup(resources);
        if (!(dict instanceof PDFDict)) return { complete: false, names };
        const bucket = dict.get(key(kind === "font" ? "Font" : "Properties"));
        if (!bucket) return { complete, names };
        const declarations = pdf.context.lookup(bucket);
        if (!(declarations instanceof PDFDict)) return { complete: false, names };
        const entries = declarations.entries();
        if (entries.length > MAX_DECLARATIONS) return { complete: false, names };
        let registered: Set<string> | undefined;
        if (kind === "optional_content_group") {
          const properties = pdf.catalog.lookup(key("OCProperties"));
          const groups = properties instanceof PDFDict ? properties.lookup(key("OCGs")) : undefined;
          if (!(groups instanceof PDFArray) || groups.size() > MAX_DECLARATIONS) return { complete: false, names };
          registered = new Set<string>();
          for (let i = 0; i < groups.size(); i++) {
            const ref = groups.get(i);
            if (ref instanceof PDFRef) registered.add(ref.toString());
            else complete = false;
          }
        }
        const seenGroups = new Set<string>();
        for (const [, ref] of entries) {
          const item = pdf.context.lookup(ref);
          if (!(item instanceof PDFDict)) { complete = false; continue; }
          if (kind === "font") {
            const base = item.lookup(key("BaseFont"));
            const type = item.lookup(key("Type")), subtype = item.lookup(key("Subtype"));
            if (!(base instanceof PDFName) || !(type instanceof PDFName) || type.decodeText() !== "Font" || !(subtype instanceof PDFName)) {
              complete = false;
              continue;
            }
            names.set(base.decodeText(), 1);
          } else {
            const type = item.lookup(key("Type"));
            if (!(type instanceof PDFName)) continue; // An ordinary marked-content property list is not itself a layer declaration.
            if (type.decodeText() === "OCMD") { complete = false; continue; }
            if (type.decodeText() !== "OCG") continue;
            const group = ref instanceof PDFRef ? ref.toString() : undefined;
            if (!group || !registered?.has(group)) { complete = false; continue; }
            if (seenGroups.has(group)) continue;
            seenGroups.add(group);
            const label = item.lookup(key("Name"));
            if (!(label instanceof PDFString || label instanceof PDFHexString)) { complete = false; continue; }
            const name = label.decodeText();
            names.set(name, (names.get(name) ?? 0) + 1);
          }
        }
      } catch {
        complete = false;
      }
      return { complete, names };
    }
    function check(names: readonly string[], kind: Parameters<typeof inspect>[0]) {
      if (!names.length) return [];
      const found = inspect(kind);
      return names.map((name) => {
        const count = found.names.get(name) ?? 0;
        return { name, state: count > 1 ? "ambiguous" as const : count === 1 ? "observed_declaration" as const
          : found.complete ? "not_observed" as const : "unverifiable" as const };
      });
    }
    return {
      scope: "pdf_page_resource_declarations_only" as const,
      fontNames: check(required.fontNames, "font"), optionalContentGroups: check(required.optionalContentGroups, "optional_content_group"),
      externalCadPrintLayerCoverage: "unsupported" as const,
    };
  }
  return { mediaBox, declarations };
}

/** Prepare one physical-media reader for selected pages. The PDF.js viewport supplies effective orientation. */
export async function readReceivedMediaBoxes(bytes: Uint8Array) {
  return (await readReceivedPlotPages(bytes)).mediaBox;
}

export async function receivedMediaBox(bytes: Uint8Array, page: number, userUnit: number, rotation: number) {
  return (await readReceivedMediaBoxes(bytes))(page, userUnit, rotation);
}
