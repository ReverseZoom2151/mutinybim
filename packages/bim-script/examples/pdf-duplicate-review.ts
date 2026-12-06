// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type RegisteredPdfDuplicateInput } from "@permitzip/bim-script";

// Replace both IDs and independently reopened observations with your retained reviewer inputs.
// The two saved rows must be like-for-like: areas, count picks, or polyline lengths.
const input: RegisteredPdfDuplicateInput = {
  rows: [
    { underlayId: "demo-floor-a", measurementId: "outline", observedDigest: "sha256:" + "3".repeat(64), observedPageSize: { x: 100, y: 80 } },
    { underlayId: "demo-floor-b", measurementId: "outline", observedDigest: "sha256:" + "4".repeat(64), observedPageSize: { x: 100, y: 80 } },
  ],
  registration: {
    modelAnchors: [{ x: 2500, y: 1000 }, { x: 3000, y: 1500 }], toleranceMm: 0.05,
    pages: [
      { underlayId: "demo-floor-a", points: [{ x: 25, y: 10 }, { x: 30, y: 15 }] },
      { underlayId: "demo-floor-b", points: [{ x: 10, y: 20 }, { x: 20, y: 30 }] },
    ],
  },
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.report("Advisory PDF duplicate review", documents.reviewRegisteredPdfDuplicates(ctx, input));
    const local = documents.prepareRegisteredPdfDuplicateDecision(ctx, input, {
      scopeIds: ["finish-package-east", "finish-package-west"], outcome: "different_scopes",
      reason: "The two scopes are listed separately in the reviewed package.",
    });
    ctx.report("Local scope decision", local);
    // Save local.decision as JSON only after reviewing it. On a later read,
    // supply new observations from both original PDF pages instead of trusting
    // stored hashes or source names from the JSON.
    if (local.kind === "recorded") {
      const [a, b] = input.rows;
      ctx.report("Recheck the retained scope decision", documents.reopenRegisteredPdfDuplicateDecision(ctx, local.decision, [
        { underlayId: a.underlayId, digest: a.observedDigest, pageSize: a.observedPageSize },
        { underlayId: b.underlayId, digest: b.observedDigest, pageSize: b.observedPageSize },
      ]));
    }
  },
});
