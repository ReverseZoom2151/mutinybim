// SPDX-License-Identifier: Apache-2.0
import { PDFDocument } from "pdf-lib";

export const pdfPointsToMm = (points: number): number => points * 25.4 / 72;

/** Prepare one physical-media reader for selected pages. The PDF.js viewport supplies effective orientation. */
export async function readReceivedMediaBoxes(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return (page: number, userUnit: number, rotation: number) => {
    const actual = pdf.getPage(page - 1).getMediaBox();
    const turn = rotation % 180 !== 0;
    return {
      widthMm: pdfPointsToMm((turn ? actual.height : actual.width) * userUnit),
      heightMm: pdfPointsToMm((turn ? actual.width : actual.height) * userUnit),
    };
  };
}

export async function receivedMediaBox(bytes: Uint8Array, page: number, userUnit: number, rotation: number) {
  return (await readReceivedMediaBoxes(bytes))(page, userUnit, rotation);
}
