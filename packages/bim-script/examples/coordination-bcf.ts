// SPDX-License-Identifier: Apache-2.0
/** The read-only BCF handoff demonstrated on Showcase sheet G-026. */
import { checks, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const finding = checks.clashes(ctx).find((row) =>
      row.rule === "clash-hard" && row.elementIds.includes("dc-crah-1") && row.elementIds.includes("show-hall-supply-s3"));
    if (!finding) throw new Error("Open the Showcase model to export the CRAH-1 clash demonstrated on sheet G-026.");
    const queued = documents.exportBcf(ctx, { finding, view: "view-3d-bcf-coordination", ifcFileName: "showcase-coordination.ifc" });
    ctx.report("Coordination handoff", { finding: queued.findingId, elements: queued.elementIds,
      camera: queued.camera?.viewId, ifc: queued.ifc.fileName, bcf: queued.bcf.fileName });
  },
});
