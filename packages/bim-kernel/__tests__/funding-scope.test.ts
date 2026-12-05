/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asRevision, canonicalJson, costReportDigest, DEFAULT_SETTINGS, fundingMapDigest, planCommit, reviewFundingScope, takeoffWithContributors,
  withUpgradePolicy, type CostReport, type FundingMap, type ModelState } from "../src";

function fixture() {
  const empty: ModelState = { modelId: "funding-model", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = withUpgradePolicy(() => true, () => planCommit(empty, [], { command: { type: "batch_edits", commands: [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "review-wall", levelId: "ground", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } },
    { type: "create_element", kind: "wall", elementId: "other-wall", levelId: "ground", placement: { kind: "line", start: { x: 0, y: 500 }, end: { x: 2000, y: 500 } }, size: { thicknessMm: 200, heightMm: 3000 } },
  ] }, baseRevision: empty.revision, actor: { id: "local", kind: "human", name: "Local" }, idempotencyKey: "funding-walls" }, () => "2026-12-05T00:00:00Z"));
  if (!result.ok) throw new Error(result.error.message);
  const m = result.model, wall = m.elements["review-wall"]!;
  const measured = takeoffWithContributors(m.elements).find((row) => row.measure.kind === "length" && row.contributors.some((c) => c.elementId === wall.id));
  if (!measured) throw new Error("Missing test quantity");
  const estimate: CostReport = { id: "estimate", revision: "02", kind: "detail_estimate",
    scope: { projectId: "sample", scopeId: "package-A", basis: "direct", currency: "USD" }, lines: [
      { sourceLine: "Costs!19", line: "Wall", category: "Building", amount: { minor: 45000, currency: "USD" }, objectIds: [wall.id] },
      { sourceLine: "Costs!20", line: "Factory testing", category: "Procurement", amount: { minor: 12500, currency: "USD" } },
      { sourceLine: "Costs!21", line: "Unknown", category: "General", amount: { minor: 2000, currency: "USD" } },
    ] };
  const estimatePin = { report: estimate, digest: costReportDigest(estimate) };
  const evidence = { id: "review", revision: "02", digest: estimatePin.digest, sourceLine: "Decision!19" };
  const map: FundingMap = { format: "mutiny-funding-map/v1", estimateDigest: estimatePin.digest, model: { id: m.modelId, revision: m.revision }, assignments: [
    { sourceLine: "Costs!19", workBreakdown: ["Shell", "Walls"], fundingScope: "Example stream", eligibility: "declared_eligible", evidence,
      basis: { kind: "model", key: measured.key, objects: [{ id: wall.id, version: wall.version }] },
      boundary: { id: "boundary-1", axis: "x", coordinateMm: 1000, source: { ...evidence, sourceLine: "Plan!2" } } },
    { sourceLine: "Costs!20", workBreakdown: ["Workshop"], fundingScope: null, eligibility: "unreviewed", evidence: null, basis: { kind: "procurement", itemKey: "factory-test" } },
  ] };
  return { m, map, estimatePin, measured };
}
const pin = (map: FundingMap) => ({ map, digest: fundingMapDigest(map) });

test("pins exact quantity and estimate scopes with a boundary finding but no amount or eligibility inference", () => {
  const { m, map, estimatePin, measured } = fixture();
  const before = canonicalJson(m);
  const reviewed = reviewFundingScope(m, estimatePin, pin(map));
  expect(canonicalJson(m)).toBe(before);
  expect(reviewed.counts).toEqual({ unclassified: 1, procurementOnly: 1, splitReview: 1 });
  expect(reviewed.rows).toMatchObject([
    { sourceLine: "Costs!19", mode: "model", amount: { minor: 45000, currency: "USD" }, declared: { eligibility: "declared_eligible", workBreakdown: ["Shell", "Walls"] },
      quantity: { key: measured.key, kind: "length", unit: "m", value: 4, contributors: [{ id: "review-wall", value: 4 }] },
      boundary: { status: "split_review", crossingObjects: ["review-wall"], unavailableObjects: [] } },
    { sourceLine: "Costs!20", mode: "procurement", itemKey: "factory-test", quantity: null, boundary: null, declared: { eligibility: "unreviewed" } },
    { sourceLine: "Costs!21", mode: "unclassified", declared: null, quantity: null },
  ]);
  expect(measured.value).toBe(6);
  expect(reviewed.limitations.join(" ")).toContain("does not allot money");
  expect(reviewFundingScope(m, estimatePin, pin(map)).receiptId).toBe(reviewed.receiptId);
  const changed: FundingMap = { ...map, assignments: [{ ...map.assignments[0]!, boundary: { ...map.assignments[0]!.boundary!, coordinateMm: 6000 } }, map.assignments[1]!] };
  const changedReview = reviewFundingScope(m, estimatePin, pin(changed));
  expect(changedReview.rows[0]?.boundary?.status).toBe("no_crossing_in_bounds");
  expect(changedReview.rows[0]?.amount).toEqual(reviewed.rows[0]?.amount);
  expect(changedReview.receiptId).not.toBe(reviewed.receiptId);
});

test("rejects stale inputs, incompatible native identities, unsupported procurement substitutions and missing declarations", () => {
  const { m, map, estimatePin } = fixture();
  const [wall, purchase] = map.assignments;
  const newRow = (row: FundingMap["assignments"][number]) => ({ ...map, assignments: [row, purchase!] });
  expect(() => reviewFundingScope({ ...m, revision: asRevision(m.revision + 1) }, estimatePin, pin(map))).toThrow("exact saved model revision");
  expect(() => reviewFundingScope(m, estimatePin, { ...pin(map), map: { ...map, assignments: [purchase!] } })).toThrow("exact pin");
  expect(() => reviewFundingScope(m, { ...estimatePin, report: { ...estimatePin.report, revision: "other" } }, pin(map))).toThrow("pinned report");
  expect(() => reviewFundingScope(m, estimatePin, pin(newRow({ ...wall!, evidence: null })))).toThrow("explicit source evidence");
  expect(() => reviewFundingScope(m, estimatePin, pin(newRow({ ...wall!, boundary: undefined, basis: { kind: "procurement", itemKey: "fake" } })))).toThrow("cannot claim a native contributor");
  if (wall?.basis.kind !== "model") throw new Error("Missing native fixture");
  const native = wall.basis;
  expect(() => reviewFundingScope(m, estimatePin, pin(newRow({ ...wall, basis: { ...native, objects: [{ id: "review-wall", version: 4000 }] } })))).toThrow("saved version");
  expect(() => reviewFundingScope(m, estimatePin, pin(newRow({ ...wall, basis: { ...native, objects: [{ id: "other-wall", version: 0 }] } })))).toThrow("different native objects");
});
