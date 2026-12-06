// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asElementId, freezeQuantityHandoff, prepareRegisteredPdfDuplicateDecision, quantityHandoff, reviewRegisteredPdfDuplicates,
  reopenRegisteredPdfDuplicateDecision, type ModelState, type RegisteredPdfDuplicateInput, type RegisteredPdfDuplicateObservations } from "../src";
import { commit, threeOffices } from "./q7-fixtures";

const p = (x: number, y: number) => ({ x, y });
const box = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)];
const level = asElementId("lvl-1"), pageSize = p(100, 80);
const digestA = "sha256:" + "3".repeat(64), digestB = "sha256:" + "4".repeat(64);
const row = (underlayId: string, measurementId: string, observedDigest: string) => ({ underlayId, measurementId, observedDigest, observedPageSize: pageSize });
const reg: RegisteredPdfDuplicateInput["registration"] = {
  modelAnchors: [p(2_500, 1_000), p(3_000, 1_500)], toleranceMm: 5,
  pages: [{ underlayId: "pdf-a", points: [p(25, 10), p(30, 15)] }, { underlayId: "pdf-b", points: [p(10, 20), p(20, 30)] }],
};
const input = (first: string, second: string): RegisteredPdfDuplicateInput => ({ rows: [row("pdf-a", first, digestA), row("pdf-b", second, digestB)], registration: reg });

function fixture(revision = false, twoLevels = false): ModelState {
  let m = threeOffices();
  if (twoLevels) m = commit(m, { type: "create_level", levelId: "other", name: "Other level", elevationMm: 3000 });
  for (const [i, id] of ["pdf-a", "pdf-b"].entries()) {
    const ref = revision ? "same-physical-drawing" : id, digest = i ? digestB : digestA, scale = i ? 50 : 100;
    m = commit(m, { type: "place_underlay", underlayId: id, levelId: i && twoLevels ? "other" : level,
      source: { format: "pdf", provider: "local", ref, name: "synthetic pin", page: 1, sourceDigest: digest } });
    m = commit(m, { type: "calibrate_underlay", underlayId: id, expectedDigest: digest, modelAt: p(i ? 2000 : 0, 0),
      calibration: { method: "two_points", a: p(0, 0), b: p(20, 0), distanceMm: scale * 20 } });
    const add = (measurementId: string, kind: "area" | "count" | "length", points: ReturnType<typeof p>[], deductionPoints?: ReturnType<typeof p>[]) => {
      m = commit(m, { type: "record_reference_measurement", underlayId: id, measurementId, label: measurementId,
        expectedDigest: digest, expectedMmPerUnit: scale, pageSize, kind, points, ...(deductionPoints ? { deductionPoints } : {}) });
      m = commit(m, { type: "review_reference_measurement", underlayId: id, measurementId, review: "accepted", observedDigest: digest, note: "Reopened fixture PDF." });
    };
    add("outline", "area", box(0, 0, 40, 40), i ? undefined : box(10, 10, 20, 20));
    add("same-pick", "count", i ? [p(10, 20)] : [p(25, 10)]);
    add("line", "length", [p(2, 2), p(12, 12)]);
    if (!i) add("baseline", "length", [p(22, 10), p(30, 10), p(35, 10)]);
    if (i) {
      add("reversed-span", "length", [p(25, 20), p(12, 20), p(8, 20)]);
      add("crossing", "length", [p(14, 14), p(14, 28)]);
      add("end-touch", "length", [p(30, 20), p(36, 20)]);
      add("nearby-parallel", "length", [p(12, 20.0004), p(25, 20.0004)]);
      add("only-within-deduction", "area", box(2, 22, 10, 10));
      add("edge-touch", "area", box(40, 0, 10, 10));
      add("moved-pick", "count", [p(10.01, 20)]);
    }
  }
  return m;
}

test("flags only positive occupied area overlap across exact files without changing quantity evidence", () => {
  const m = fixture(), before = freezeQuantityHandoff(quantityHandoff(m));
  const result = reviewRegisteredPdfDuplicates(m, input("outline", "outline"));
  expect(result).toMatchObject({ status: "possible_duplicate", evidence: "registered_overlapping_area", relation: "different_sources",
    sources: [{ source: { sourceDigest: digestA } }, { source: { sourceDigest: digestB } }], capture: { revision: m.revision } });
  expect(result).not.toHaveProperty("value");
  expect(result).not.toHaveProperty("total");
  expect(reviewRegisteredPdfDuplicates(m, input("outline", "only-within-deduction"))).toMatchObject({ status: "no_shared_geometry", evidence: null });
  expect(reviewRegisteredPdfDuplicates(m, input("outline", "edge-touch"))).toMatchObject({ status: "no_shared_geometry", evidence: null });
  expect(freezeQuantityHandoff(quantityHandoff(m))).toBe(before);
});

test("keeps revisions separate, matches the same registered pick and does not merge a nearby moved mark", () => {
  const m = fixture(true), exact = reviewRegisteredPdfDuplicates(m, input("same-pick", "same-pick"));
  expect(exact).toMatchObject({ status: "possible_duplicate", evidence: "registered_shared_pick", relation: "different_revisions" });
  const moved = reviewRegisteredPdfDuplicates(m, input("same-pick", "moved-pick"));
  expect(moved).toMatchObject({ status: "no_shared_geometry", evidence: null, relation: "different_revisions" });
  expect(moved.receiptId).not.toBe(exact.receiptId);
  expect(reviewRegisteredPdfDuplicates(m, input("same-pick", "same-pick"))).toEqual(exact);
});

test("wrong pins, extent, placement or frame never give the clear result", () => {
  const m = fixture(), distinct = input("outline", "outline");
  expect(reviewRegisteredPdfDuplicates(m, { ...distinct, rows: [distinct.rows[0], row("pdf-b", "outline", digestA)] })).toMatchObject({ status: "not_checked", reason: "stale" });
  expect(reviewRegisteredPdfDuplicates(m, { ...distinct, rows: [distinct.rows[0], { ...distinct.rows[1], observedPageSize: p(101, 80) }] }))
    .toMatchObject({ status: "not_checked", reason: "stale" });
  const moved = commit(m, { type: "calibrate_underlay", underlayId: "pdf-b", expectedDigest: digestB, modelAt: p(2003, 0),
    calibration: { method: "two_points", a: p(0, 0), b: p(20, 0), distanceMm: 1000 } });
  expect(reviewRegisteredPdfDuplicates(moved, distinct)).toMatchObject({ status: "not_checked", reason: "stale" });
  expect(reviewRegisteredPdfDuplicates(fixture(false, true), distinct)).toMatchObject({ status: "not_checked", reason: "registration_failed" });
  expect(reviewRegisteredPdfDuplicates(m, { ...distinct, registration: { ...reg, modelAnchors: [p(2_507, 1_000), p(3_000, 1_500)] } }))
    .toMatchObject({ status: "not_checked", reason: "registration_failed" });
  expect(reviewRegisteredPdfDuplicates(m, input("line", "outline"))).toMatchObject({ status: "not_checked", reason: "unsupported" });
  expect(reviewRegisteredPdfDuplicates(m, input("missing", "outline"))).toMatchObject({ status: "not_checked", reason: "missing" });
  const omitted = commit(m, { type: "review_reference_measurement", underlayId: "pdf-b", measurementId: "outline", review: "omitted", note: "Replaced." });
  expect(reviewRegisteredPdfDuplicates(omitted, distinct)).toMatchObject({ status: "not_checked", reason: "not_accepted" });
});

test("flags a reversed shared length span across exact revisions, never a point crossing, touch or nearby parallel trace", () => {
  const m = fixture(true), before = freezeQuantityHandoff(quantityHandoff(m));
  const result = reviewRegisteredPdfDuplicates(m, input("baseline", "reversed-span"));
  expect(result).toMatchObject({ status: "possible_duplicate", evidence: "registered_shared_line_span", relation: "different_revisions" });
  expect(result).not.toHaveProperty("total");
  for (const row of ["crossing", "end-touch", "nearby-parallel"]) {
    expect(reviewRegisteredPdfDuplicates(m, input("baseline", row))).toMatchObject({ status: "no_shared_geometry", evidence: null });
  }
  expect(freezeQuantityHandoff(quantityHandoff(m))).toBe(before);
});

function fresh(review: RegisteredPdfDuplicateInput): RegisteredPdfDuplicateObservations {
  const [a, b] = review.rows;
  const observe = (r: typeof a) => ({ underlayId: r.underlayId, digest: r.observedDigest, pageSize: r.observedPageSize });
  return [observe(a), observe(b)];
}

test("saves and reopens separate scope for a coincident mark on a retained revision without altering amounts", () => {
  const model = fixture(true), review = input("same-pick", "same-pick");
  const totals = freezeQuantityHandoff(quantityHandoff(model)), before = JSON.stringify(model);
  const scope = { outcome: "different_scopes", scopeIds: ["finish-east", "device-east"], reason: "Two item roles share this location." } as const;
  const recorded = prepareRegisteredPdfDuplicateDecision(model, review, { ...scope, scopeIds: [...scope.scopeIds] });
  expect(recorded).toMatchObject({ kind: "recorded", decision: { geometry: "possible_duplicate", disposition: scope } });
  if (recorded.kind !== "recorded") throw new Error(recorded.reason);
  const dir = mkdtempSync(join(tmpdir(), "pdf-scope-review-"));
  const file = join(dir, "decision.json"), snapshot = join(dir, "model.json");
  try {
    writeFileSync(file, JSON.stringify(recorded.decision), { flag: "wx" });
    writeFileSync(snapshot, before, { flag: "wx" });
    const reopenedModel = JSON.parse(readFileSync(snapshot, "utf8")) as ModelState;
    const receipt: unknown = JSON.parse(readFileSync(file, "utf8"));
    expect(reopenRegisteredPdfDuplicateDecision(reopenedModel, receipt, fresh(review))).toEqual(recorded);
    expect(freezeQuantityHandoff(quantityHandoff(reopenedModel))).toBe(totals);
    const later = commit(reopenedModel, { type: "create_level", levelId: "unrelated", name: "Unrelated level", elevationMm: 3000 });
    expect(reopenRegisteredPdfDuplicateDecision(later, receipt, fresh(review))).toEqual(recorded);
    const replacement = fresh(review);
    replacement[1] = { ...replacement[1], digest: "sha256:" + "7".repeat(64) };
    expect(reopenRegisteredPdfDuplicateDecision(reopenedModel, receipt, replacement)).toMatchObject({ kind: "withheld", reason: expect.stringContaining("source") });
    expect(reopenRegisteredPdfDuplicateDecision({ ...reopenedModel, modelId: "other-model" }, receipt, fresh(review))).toMatchObject({ kind: "withheld" });
    expect(reopenRegisteredPdfDuplicateDecision(reopenedModel, { ...recorded.decision, disposition: { ...scope, reason: "Substituted rationale." } }, fresh(review))).toMatchObject({ kind: "withheld" });
    const changed = commit(reopenedModel, { type: "review_reference_measurement", underlayId: "pdf-b", measurementId: "same-pick",
      review: "accepted", observedDigest: digestB, note: "A new review of the same bytes." });
    expect(reopenRegisteredPdfDuplicateDecision(changed, receipt, fresh(review))).toMatchObject({ kind: "withheld", reason: expect.stringContaining("measurement") });
    expect(JSON.stringify(model)).toBe(before);
  } finally { unlinkSync(file); unlinkSync(snapshot); rmdirSync(dir); }
});

test("supports separately declared kinds without comparing them and never resolves a misspelled item ID", () => {
  const model = fixture(), mixed = input("baseline", "outline");
  expect(prepareRegisteredPdfDuplicateDecision(model, mixed, {
    scopeIds: ["edge", "filled"], outcome: "different_scopes", reason: "Line versus occupied area.",
  })).toMatchObject({ kind: "recorded", decision: { geometry: "different_quantity_kinds" } });
  expect(prepareRegisteredPdfDuplicateDecision(model, mixed, {
    scopeIds: ["edge", "edge"], outcome: "same_scope", reason: "An invalid merger attempt.",
  })).toMatchObject({ kind: "withheld", reason: expect.stringContaining("comparable") });
  expect(prepareRegisteredPdfDuplicateDecision(model, input("same-pick", "same-pick"), {
    scopeIds: ["insulation", "insulaton"], outcome: "same_scope", reason: "Similar spelling is not identity.",
  })).toMatchObject({ kind: "withheld", reason: expect.stringContaining("scope IDs") });
  expect(prepareRegisteredPdfDuplicateDecision(model, input("same-pick", "moved-pick"), {
    scopeIds: ["insulation", "insulation"], outcome: "needs_review", reason: "An apparent revision move needs a human check.",
  })).toMatchObject({ kind: "recorded", decision: { geometry: "no_shared_geometry", disposition: { outcome: "needs_review" } } });
});
