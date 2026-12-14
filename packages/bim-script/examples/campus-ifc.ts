/** Inspect both Showcase samples. Set write_files only when you want two IFC files. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["slab", "run_segment"] },
  parameters: { write_files: { type: "boolean", label: "Export both slab and segment samples", default: false } },
  run(ctx, { write_files }) {
    const samples = [
      { name: "studio", elements: ["slab-l1-main", "sa-main-s3"] },
      { name: "data-hall", elements: ["slab-dh-l1", "show-hall-tray-s1"] },
    ];
    for (const { name, elements } of samples) {
      const ready = ctx.model.ofKind("slab").some(el => el.id === elements[0])
        && ctx.model.ofKind("run_segment").some(el => el.id === elements[1]);
      ctx.report(name, { elements, ready });
      if (write_files) {
        if (!ready) throw new Error("Open Showcase to export the two samples.");
        documents.exportModel(ctx, { format: "ifc", scope: { elements }, fileName: name + "-sample.ifc" });
      }
    }
  },
});
