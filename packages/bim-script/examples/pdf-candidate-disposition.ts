/** Synthetic accepted traces and a reviewed candidate pair. Original checks belong to the host. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["drawing_underlay", "determination"], levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review two shifted synthetic quantity traces without merging them");
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const observedPageSize = { x: 200, y: 200 };
    const prepare = (offset: number, tag: string) => {
      const underlayId = ctx.id("reference");
      const sourceDigest = "sha256:" + tag.repeat(64);
      const a = { x: 20 + offset, y: 20 }, b = { x: 120 + offset, y: 20 };
      ctx.edit({ type: "place_underlay", underlayId, levelId, opacityPct: 0,
        source: { format: "pdf", provider: "example.synthetic", ref: "scope-revision-" + tag, name: "Synthetic takeoff", page: 1, sourceDigest } });
      ctx.edit({ type: "calibrate_underlay", underlayId, expectedDigest: sourceDigest, modelAt: { x: 0, y: 0 },
        calibration: { method: "two_points", a, b, distanceMm: 5000 } });
      const measurementId = documents.recordReferenceMeasurement(ctx, {
        underlayId, expectedDigest: sourceDigest, expectedMmPerUnit: 50, pageSize: observedPageSize,
        kind: "length", label: "Wall in the estimating scope", points: [a, b],
      });
      documents.reviewReferenceMeasurement(ctx, { underlayId, measurementId, review: "accepted", observedDigest: sourceDigest,
        note: "The example supplies synthetic current source observations." });
      return { underlayId, measurementId, observedDigest: sourceDigest, observedPageSize, pageAnchors: [a, b] as [typeof a, typeof b] };
    };
    const pair = { rows: [prepare(0, "a"), prepare(15, "b")], modelAnchors: [{ x: 0, y: 0 }, { x: 5000, y: 0 }], toleranceMm: 1 } satisfies Parameters<typeof documents.inspectPdfCandidatePair>[1];
    const review = documents.inspectPdfCandidatePair(ctx, pair);
    if (review.status === "withheld") throw new Error(review.reason);
    ctx.report("Registered evidence, not merged quantities", review.evidence);
    // Example of a deliberately selected disposition, not one inferred by the helper.
    const result = documents.recordPdfCandidateDisposition(ctx, pair, { basisDigest: review.basisDigest,
      scopeIds: ["wall-scope", "wall-scope"], disposition: "same_scope", candidateReason: "equivalent_shift",
      reason: "The synthetic revision moved the same wall on the paper, not in the estimating scope.", decidedBy: "Synthetic reviewer",
    });
    if (result.status === "withheld") throw new Error(result.reason);
    ctx.report("Candidate decision to approve", result);
  },
});
