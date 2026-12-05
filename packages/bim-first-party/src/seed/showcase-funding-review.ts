// SPDX-License-Identifier: Apache-2.0
import { costReportDigest, elementsOfKind, fundingMapDigest, reviewFundingScope, takeoffWithContributors,
  type Command, type CostReport, type FundingMap, type ModelState } from "@permitzip/bim-kernel";

/** Reuse one actual saved Showcase contributor, but only invented commercial rows. */
export function showcaseFundingReview(model: ModelState): readonly Command[] {
  const native = elementsOfKind(model.elements, "wall").find((wall) => Math.abs(wall.start.x - wall.end.x) > 500);
  const row = native && takeoffWithContributors(model.elements).find((q) => q.measure.kind === "length" && q.contributors.some((c) => c.elementId === native.id));
  if (!native || !row) throw new Error("Showcase needs one measured wall for the funding evidence example.");
  const report: CostReport = { id: "showcase-estimate-only", revision: "02", kind: "detail_estimate",
    scope: { projectId: model.modelId, scopeId: "demo-funding", basis: "direct example costs", currency: "USD" }, lines: [
      { sourceLine: "Costs!19", line: "Site boundary wall", category: "Building", amount: { minor: 45000, currency: "USD" }, objectIds: [native.id] },
      { sourceLine: "Costs!20", line: "Factory testing", category: "Procurement", amount: { minor: 12500, currency: "USD" } },
      { sourceLine: "Costs!21", line: "Not yet classified", category: "General", amount: { minor: 2000, currency: "USD" } },
    ] };
  const estimateDigest = costReportDigest(report);
  const evidence = { id: "showcase-funding-register", revision: "02", digest: estimateDigest, sourceLine: "Review!7" };
  const map: FundingMap = { format: "mutiny-funding-map/v1", estimateDigest, model: { id: model.modelId, revision: model.revision }, assignments: [
    { sourceLine: "Costs!19", workBreakdown: ["Shell", "Walls"], fundingScope: "Example stream", eligibility: "declared_eligible", evidence,
      basis: { kind: "model", key: row.key, objects: [{ id: native.id, version: native.version }] },
      boundary: { id: "demo-axis", axis: "x", coordinateMm: (native.start.x + native.end.x) / 2, source: { ...evidence, sourceLine: "Review!8" } } },
    { sourceLine: "Costs!20", workBreakdown: ["Delivery", "Workshop"], fundingScope: null, eligibility: "unreviewed", evidence: null,
      basis: { kind: "procurement", itemKey: "factory-test" } },
  ] };
  const review = reviewFundingScope(model, { report, digest: estimateDigest }, { map, digest: fundingMapDigest(map) });
  const sheet = "sheet-g902-funding-review";
  return [
    { type: "create_sheet", sheetId: sheet, number: "G-902", name: "Funding scope review", group: "General", sortOrder: 902 },
    { type: "create_text_note", itemId: "note-g902-evidence", ownerId: sheet, at: { x: 65, y: 145 }, width: 580, textSize: 4.5, paragraphs: [
      { runs: [{ text: "FUNDING SCOPE REVIEW · SYNTHETIC SHOWCASE ONLY", bold: true }] },
      { runs: [{ text: `Saved model revision ${review.model.revision}. Geometry only flags splits for review; it does not determine eligibility.` }] },
      ...review.rows.map((r) => ({ runs: [{ text: `${r.sourceLine} · ${r.line} · ${r.mode === "procurement" ? "Procurement only, no geometry" : r.mode === "model" ? "Native quantity evidence" : "Unclassified"}${r.boundary?.status === "split_review" ? " · Boundary split to review" : ""}.` }] })),
      { runs: [{ text: "Declared eligibility is not approval. Amounts and commercial inputs stay off the sheet." }] },
    ] },
  ];
}
