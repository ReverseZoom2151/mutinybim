// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { sha256HexOf } from "@permitzip/bim-kernel";

const MAX_FILE_BYTES = 48_000;
const pinSchema = z.strictObject({
  format: z.literal("mutiny-survey-csv/v1"),
  byteCount: z.number().int().min(1).max(MAX_FILE_BYTES),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
});
const attachmentSchema = z.strictObject({
  file: pinSchema, hex: z.string().min(2).max(2 * MAX_FILE_BYTES).regex(/^(?:[a-f0-9]{2})+$/u),
});
export type SurveyControlFilePin = z.input<typeof pinSchema>;
export type SurveyControlFileAttachment = z.input<typeof attachmentSchema>;

/** Re-open caller-supplied bytes against a separately retained pin. No file path or model write. */
export function openSurveyControlFile(input: SurveyControlFileAttachment, expected: SurveyControlFilePin): { csv: string; file: SurveyControlFilePin } {
  const parsed = attachmentSchema.parse(input);
  const file = pinSchema.parse(expected);
  if (parsed.file.byteCount !== file.byteCount || parsed.file.digest !== file.digest || parsed.hex.length !== file.byteCount * 2) {
    throw new Error("The attached file differs from the separately retained survey pin.");
  }
  const bytes = new Uint8Array(file.byteCount);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(parsed.hex.slice(i * 2, i * 2 + 2), 16);
  if (`sha256:${sha256HexOf(bytes)}` !== file.digest) throw new Error("The attached bytes no longer match their survey pin.");
  // Keep the BOM and every line ending, even though the geometry parser ignores the first BOM.
  return { csv: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), file };
}
