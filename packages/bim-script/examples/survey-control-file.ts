// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, type SurveyControlFilePin } from "@permitzip/bim-script";

// A synthetic file bundle. In practice, reopen exact bytes with the pin kept separately.
const file: SurveyControlFilePin = { format: "mutiny-survey-csv/v1", byteCount: 53,
  digest: "sha256:df30ceacb9b3dcbbd16aa5c96a4bd60d276e8b003a3f33aa46ca58623581979d" };
const attachment = { file, hex: "efbbbf69642c65617374696e672c6e6f727468696e672c656c65766174696f6e0d0a43502d322c3132362c3234372c31312e350d0a" };
const source = { label: "Example survey intake", crsCode: "LOCAL:SITE-1", horizontalDatum: "Site 1 Grid", verticalDatum: "Site 1 Level", linearUnit: "m" as const };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["site"] },
  parameters: {},
  run(ctx) {
    const input = { attachment, expectedFile: file, source, select: "CP-2" };
    const current = building.verifySurveyBenchmarkFile(ctx, input);
    ctx.report("Saved benchmark readback", current);
    if (current.status !== "verified") ctx.report("Review pinned survey file first", building.surveyControlFileReceipt(ctx, input));
    // To stage, supply the separately reviewed receipt in a new script and apply through normal approval.
  },
});
