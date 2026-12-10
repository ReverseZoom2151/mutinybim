// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["underlay-review-vector-marks"] },
  parameters: {
    verified_original: { type: "text", label: "Digest of original PDF bytes verified by the reviewer", default: "sha256:8d59bbf94a3f165a7f013728ba6f2ed58e7856abb5347cd9f24b70289365c217" },
    allow_right_angles: { type: "boolean", label: "Allow supported proper right-angle transforms", default: false },
    review_basis: { type: "text", label: "Review digest from one candidate below", default: "" },
    allow_scale: { type: "boolean", label: "Allow uniform scale for that exact candidate", default: false },
    allow_mirror: { type: "boolean", label: "Allow reflection for that exact candidate", default: false },
  },
  run(ctx, values) {
    // The default digest belongs only to the independently generated synthetic Showcase PDF.
    const shared = { underlayId: "underlay-review-vector-marks", verifiedOriginalDigest: values.verified_original,
      exemplar: [1, 2, 3], allowQuarterTurns: values.allow_right_angles,
      ...(values.review_basis ? { review: { basisDigest: values.review_basis, allow: [
        ...(values.allow_scale ? ["uniform_scale" as const] : []), ...(values.allow_mirror ? ["mirror" as const] : []),
      ] } } : {}) };
    const candidates = [
      { label: "Exact", segments: [4, 5, 6] }, { label: "Scaled", segments: [7, 8, 9] },
      { label: "Mirrored", segments: [10, 11, 12] }, { label: "Quarter-turn", segments: [13, 14, 15] },
      { label: "Changed outline", segments: [16, 17, 18] },
    ];
    for (const { label, segments: candidate } of candidates) {
      ctx.report(label, documents.reviewUnderlayVectorMarks(ctx, { ...shared, candidate }));
    }
    ctx.label("Review explicitly selected PDF vector marks without counting them");
  },
});
