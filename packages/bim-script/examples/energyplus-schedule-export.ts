// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

/** Run on a saved model that pins Thermal & Energy. Read schedule warnings in the export receipt. */
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    documents.exportModel(ctx, { format: "thermal.epjson", fileName: "energyplus-schedules.epjson",
      label: "EnergyPlus epJSON with schedule basis warnings" });
  },
});
