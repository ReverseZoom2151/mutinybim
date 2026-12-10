import { inspectPdfCandidatePair, preparePdfCandidateDisposition, takeoffTotals, type PdfCandidatePair, type PdfCandidateChoice } from "../src";
import { commit, threeOffices } from "./q7-fixtures";

const pageSize = { x: 200, y: 200 };
const rectangle = (x: number) => [{ x, y: 20 }, { x: x + 20, y: 20 }, { x: x + 20, y: 40 }, { x, y: 40 }];
function fixture(kind: "area" | "count" = "area", x = 35, secondAsset = "revision-b") {
  let model = threeOffices();
  const level = Object.values(model.elements).find((e) => e.kind === "level")!;
  function append(tag: string, offset: number, x: number, kind: "area" | "count", asset: string, label: string) {
    const underlayId = "pair-" + tag, measurementId = "measure-" + tag, observedDigest = "sha256:" + tag.repeat(64);
    const a = { x: offset, y: 0 }, b = { x: 100 + offset, y: 0 };
    model = commit(model, { type: "place_underlay", underlayId, levelId: level.id,
      source: { format: "pdf", provider: "demo", ref: asset, name: "Synthetic plan", page: 1, sourceDigest: observedDigest } });
    model = commit(model, { type: "calibrate_underlay", underlayId, expectedDigest: observedDigest, modelAt: { x: 0, y: 0 },
      calibration: { method: "two_points", a, b, distanceMm: 5000 } });
    model = commit(model, { type: "record_reference_measurement", underlayId, measurementId, label, expectedDigest: observedDigest,
      expectedMmPerUnit: 50, kind, pageSize, points: kind === "area" ? rectangle(x) : [{ x, y: 20 }] });
    model = commit(model, { type: "review_reference_measurement", underlayId, measurementId, review: "accepted",
      observedDigest, note: "Original observed for this control." });
    return { underlayId, measurementId, observedDigest, observedPageSize: pageSize, pageAnchors: [a, b] as [typeof a, typeof b] };
  }
  const pair: PdfCandidatePair = {
    rows: [append("a", 0, 20, "area", "revision-a", "Valve room"), append("b", 15, x, kind, secondAsset, "Vlave room")],
    modelAnchors: [{ x: 0, y: 0 }, { x: 5000, y: 0 }], toleranceMm: 1,
  };
  const reviewed = inspectPdfCandidatePair(model, pair);
  if (reviewed.status === "withheld") throw new Error(reviewed.reason);
  const same: PdfCandidateChoice = { basisDigest: reviewed.basisDigest,
    scopeIds: ["scope-a", "scope-a"], disposition: "same_scope", candidateReason: "equivalent_shift",
    reason: "Explicit reviewer choice.", decidedBy: "Synthetic reviewer",
  };
  return { pair, model, reviewed, same };
}

test("a shifted equivalent's explicit approved decision survives reopening without altering quantities or source rows", () => {
  const { model, pair, reviewed, same } = fixture();
  expect(reviewed).toMatchObject({ evidence: "equivalent_geometry", saved: undefined });
  const result = preparePdfCandidateDisposition(model, pair, same);
  if (result.status !== "prepared") throw new Error(result.reason);
  const recorded = commit(model, { type: "record_determination", confidence: "medium", ...result.input });
  const rebuilt = JSON.parse(JSON.stringify(recorded)) as typeof recorded;
  const reopened = inspectPdfCandidatePair(rebuilt, pair);
  expect(reopened).toMatchObject({ basisDigest: reviewed.basisDigest,
    saved: { id: result.input.determinationId, state: "current", disposition: "same_scope", candidateReason: "equivalent_shift",
      scopes: [{ underlayId: pair.rows[0].underlayId, scopeId: "scope-a" }, { underlayId: pair.rows[1].underlayId, scopeId: "scope-a" }] } });
  expect(takeoffTotals(rebuilt.elements)).toEqual(takeoffTotals(model.elements));
  expect(rebuilt.elements[pair.rows[0].underlayId]).toEqual(model.elements[pair.rows[0].underlayId]);
  expect(rebuilt.elements[pair.rows[1].underlayId]).toEqual(model.elements[pair.rows[1].underlayId]);
  expect(result.input.inputs.filter((input) => input.evidence).map((input) => input.evidence?.assetRef)).toEqual(["revision-a", "revision-b"]);
  expect(preparePdfCandidateDisposition(rebuilt, pair, same)).toMatchObject({ status: "withheld", reason: expect.stringContaining("already") });
  const reversed: PdfCandidatePair = { ...pair, rows: [pair.rows[1], pair.rows[0]] };
  expect(inspectPdfCandidatePair(rebuilt, reversed)).toMatchObject({ key: reviewed.key, saved: { state: "different_basis" } });
});

test("positive area overlap is not an implicit same scope; an explicit distinct outcome stays distinct", () => {
  const { model, pair, reviewed, same } = fixture("area", 45);
  expect(reviewed.evidence).toBe("overlap");
  const distinct = { ...same, candidateReason: "distinct_overlap", disposition: "different_scopes",
    scopeIds: ["scope-a", "scope-b"] } satisfies PdfCandidateChoice;
  expect(preparePdfCandidateDisposition(model, pair, distinct)).toMatchObject({ status: "prepared", input: { value: "different_scopes" } });
  expect(preparePdfCandidateDisposition(model, pair, { ...distinct, scopeIds: same.scopeIds })).toMatchObject({ status: "withheld" });
  expect(preparePdfCandidateDisposition(model, pair, same)).toMatchObject({ status: "withheld" });
});

test("differently spelled labels with unlike quantity kinds cannot be saved as equivalent", () => {
  const { model, pair, reviewed, same } = fixture("count");
  expect(reviewed.evidence).toBe("incomparable");
  expect(preparePdfCandidateDisposition(model, pair, { ...same, candidateReason: "spelling_variant" })).toMatchObject({ status: "withheld" });
  const result = preparePdfCandidateDisposition(model, pair, { ...same, candidateReason: "spelling_variant", disposition: "unresolved" });
  expect(result).toMatchObject({ status: "prepared", input: { value: "unresolved" } });
});

test("wrong observation, wrong exact scope pin, altered placement and source paths cannot make a current record", () => {
  const { model, pair, same } = fixture();
  expect(preparePdfCandidateDisposition(model, pair, { ...same, basisDigest: pair.rows[0].observedDigest })).toMatchObject({ status: "withheld" });
  expect(preparePdfCandidateDisposition(model, pair, { ...same, scopeIds: ["scope-a", "distractor"] })).toMatchObject({ status: "withheld" });
  const wrongSecond = { ...pair.rows[1], observedDigest: pair.rows[0].observedDigest };
  expect(inspectPdfCandidatePair(model, { ...pair, rows: [pair.rows[0], wrongSecond] })).toMatchObject({ status: "withheld" });
  const wrongSize = { ...pair.rows[1], observedPageSize: { x: 200, y: 300 } };
  expect(inspectPdfCandidatePair(model, { ...pair, rows: [pair.rows[0], wrongSize] })).toMatchObject({ status: "withheld" });
  const moved = commit(model, { type: "edit_underlay", underlayId: pair.rows[0].underlayId, rotationDeg: 90 });
  expect(preparePdfCandidateDisposition(moved, pair, same)).toMatchObject({ status: "withheld" });
  const url = fixture("area", 35, "https://example.test/reference.pdf");
  expect(preparePdfCandidateDisposition(url.model, url.pair, url.same)).toMatchObject({ status: "withheld" });
});

test("the registration tolerance does not turn touching or nearby area polygons into overlap", () => {
  for (const x of [55, 55.01]) {
    const { model, pair, reviewed, same } = fixture("area", x);
    expect(reviewed.evidence).toBe("no_shared_geometry");
    expect(preparePdfCandidateDisposition(model, pair, same)).toMatchObject({ status: "withheld" });
  }
});
