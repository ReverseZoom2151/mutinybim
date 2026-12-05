/** Read a Showcase wall and roof. The demonstration requirement page is intentionally unavailable. */
import { checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["w-l2-para-e", "roof-east-flat", "fire-basis-page"] },
  parameters: {},
  run(ctx) {
    const basis = { underlayId: "fire-basis-page", digest: "sha256:" + "1".repeat(64), locator: "Demo requirement W-1" };
    ctx.report("Fire evidence and missing references", checks.assemblyFireEvidence(ctx, { rows: [
      { id: "W-1", role: "wall", participants: ["w-l2-para-e"],
        requirement: { performance: { kind: "resistance", duration: units.of("time", 60, "min"), criteria: "Example test method" }, basis } },
      { id: "W-R1", role: "assembly_join", participants: ["w-l2-para-e", "roof-east-flat"] },
    ] }));
  },
});
