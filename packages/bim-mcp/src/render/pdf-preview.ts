// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";
import { sheetPdfSchema, type SheetPdf } from "@permitzip/bim-kernel";
import { RENDER_MAX_LONG_EDGE_PX } from "@permitzip/bim-script/render-limits";

/**
 * Only the time- and memory-limited drawing process opens PDFs. Read the
 * same portable bytes as the editor, never a file id, path or remote URL.
 * A failed page leaves the existing labelled frame and warning in place.
 */
export async function previewPlacedPdf(pdf: SheetPdf, requestedPx: number): Promise<string | null> {
  if (!sheetPdfSchema.safeParse(pdf).success) return null;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const resources = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({
    data: new Uint8Array(Buffer.from(pdf.uri.slice("data:application/pdf;base64,".length), "base64")),
    useWorkerFetch: false, useWasm: false, useSystemFonts: false, disableFontFace: true,
    standardFontDataUrl: path.join(resources, "standard_fonts") + path.sep,
    cMapUrl: path.join(resources, "cmaps") + path.sep, cMapPacked: true,
    stopAtErrors: true, maxImageSize: 16_000_000, verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(pdf.page);
    const full = page.getViewport({ scale: 1 });
    if (Math.abs(full.width / full.height / pdf.aspect - 1) > 0.001) return null;
    // The editor measures margins on the visible, already rotated page.
    const { left, right, top, bottom } = pdf.crop;
    const width = full.width * (1 - left - right);
    const height = full.height * (1 - top - bottom);
    const scale = Math.min(requestedPx / Math.max(width, height), RENDER_MAX_LONG_EDGE_PX / Math.max(full.width, full.height));
    if (!Number.isFinite(scale) || scale <= 0) return null;
    const viewport = page.getViewport({ scale, offsetX: -left * full.width * scale, offsetY: -top * full.height * scale });
    // PDF.js supplies its own Node canvas and types this factory as object.
    const factory = doc.canvasFactory as {
      create(w: number, h: number): { canvas: HTMLCanvasElement };
      destroy(target: { canvas: HTMLCanvasElement }): void;
    };
    const target = factory.create(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    try {
      await page.render({ canvas: target.canvas, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      return target.canvas.toDataURL("image/png");
    } finally {
      factory.destroy(target);
    }
  } finally {
    await task.destroy();
  }
}
