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
  },
});
