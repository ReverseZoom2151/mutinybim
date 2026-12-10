/** Read the door and its host from Showcase sheet A-101 in the saved model. */
import { defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    if (!ctx.model.ofKind("opening").some((element) => element.id === "d-102") ||
        !ctx.model.ofKind("wall").some((element) => element.id === "w-l1-core")) {
      ctx.report("Interchange evidence", "Run on the saved Showcase to review door D102 and its host wall.");
      return;
    }
    const report = await documents.interchangeParity(ctx, { elements: ["w-l1-core", "d-102"], tolerance: units.mm(1) });
    ctx.report("Interchange evidence", report);
  },
});
