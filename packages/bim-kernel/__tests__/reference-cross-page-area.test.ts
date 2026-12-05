import {
  asElementId, CROSS_PAGE_REFERENCE_AREA_FEATURE, freezeQuantityHandoff, quantityHandoff, takeoffTotals,
  type Command, type DrawingUnderlay, type ModelState,
} from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const first = asElementId("pdf-first"), second = asElementId("pdf-second");
const firstSize = { x: 100, y: 80 }, secondSize = { x: 120, y: 90 };
const digest = "sha256:" + "3".repeat(64), changed = "sha256:" + "4".repeat(64);
const source = { format: "pdf", provider: "local", ref: "floor-set", name: "Synthetic floors", sourceDigest: digest } as const;
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const firstHole = box(20, 20, 10, 10), secondHole = box(20, 20, 20, 30);
const observe = [{ underlayId: first, digest, pageSize: firstSize }, { underlayId: second, digest, pageSize: secondSize }] satisfies
  Extract<Command, { type: "record_cross_page_reference_area" }>["observedPages"];
const record = {
  type: "record_cross_page_reference_area", underlayId: first, measurementId: "both", label: "Both floors",
  firstMeasurementId: "a", secondUnderlayId: second, secondMeasurementId: "b", observedPages: observe,
} satisfies Command;
const accept = {
  type: "review_reference_measurement", underlayId: first, measurementId: "both",
  review: "accepted", observedPages: observe, note: "These sections cover separate floors.",
} satisfies Command;

function ready({ secondPage = 2, secondDigest = digest, firstDigest = digest, acceptSecond = true, secondFormat = "pdf" }: {
  secondPage?: number; secondDigest?: string; firstDigest?: string; acceptSecond?: boolean; secondFormat?: "pdf" | "image";
} = {}) {
  let m = threeOffices();
  for (const [underlayId, measurementId, page, sourceDigest, format, pageSize, scale, points, deductionPoints] of [
    [first, "a", 1, firstDigest, "pdf", firstSize, 100, box(10, 10, 40, 30), firstHole],
    [second, "b", secondPage, secondDigest, secondFormat, secondSize, 50, box(10, 5, 55, 80), secondHole],
  ] as const) {
    m = commit(m, { type: "place_underlay", underlayId, levelId: asElementId("lvl-1"), source: { ...source, sourceDigest, page, format } });
    m = commit(m, { type: "calibrate_underlay", underlayId, expectedDigest: sourceDigest, calibration: {
      method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: scale * 40,
    } });
    if (format !== "pdf") continue;
    m = commit(m, { type: "record_reference_measurement", underlayId, measurementId, label: measurementId,
      expectedDigest: sourceDigest, expectedMmPerUnit: scale, pageSize, kind: "area", points, deductionPoints });
    if (underlayId === first || acceptSecond) m = commit(m, { type: "review_reference_measurement",
      underlayId, measurementId, observedDigest: sourceDigest, review: "accepted", note: "Read this page." });
  }
  return m;
}

const observedDigests = new Map<string, string>([[first, digest], [second, digest]]);
const observedPageSizes = new Map([[first, firstSize], [second, secondSize]]) as ReadonlyMap<string, typeof firstSize>;
const options = { observedDigests, observedPageSizes };
const view = (model: ModelState, id = first) => model.elements[id] as DrawingUnderlay;
const row = (model: ModelState, opts = options) => quantityHandoff(model, opts).pdfMeasurements.find((r) => r.id === "both");

it("sums separately calibrated sections, preserves exact receipts and does not change takeoff or either original area", () => {
  const start = ready();
  const native = takeoffTotals(start.elements);
  const a = view(start).referenceMeasurements?.[0];
  const b = view(start, second);
  const pending = commit(start, record);
  expect(row(pending)?.status).toBe("pending");
  const accepted = commit(pending, accept);
  expect(view(accepted).referenceMeasurements?.[0]).toEqual(a);
  expect(view(accepted, second)).toEqual(b);
  expect(takeoffTotals(accepted.elements)).toEqual(native);
  expect(row(accepted)).toMatchObject({
    points: [], status: "accepted", value: 20.5, crossPageArea: {
      gross: 23, excluded: 2.5, net: 20.5, unit: "m2", nonAdditive: true,
      sections: [
        { underlayId: first, measurementId: "a", source: { page: 1, digest }, calibration: { mmPerUnit: 100 }, pageSize: firstSize,
          gross: 12, excluded: 1, net: 11, regions: [{ points: box(10, 10, 40, 30), deductions: [{ points: firstHole, excluded: 1 }] }] },
        { underlayId: second, measurementId: "b", source: { page: 2, digest }, calibration: { mmPerUnit: 50 }, pageSize: secondSize,
          gross: 11, excluded: 1.5, net: 9.5, regions: [{ points: box(10, 5, 55, 80), deductions: [{ points: secondHole, excluded: 1.5 }] }] },
      ],
    },
  });
  const report = quantityHandoff(accepted, options);
  const frozen = freezeQuantityHandoff(report);
  const replaced = commit(accepted, { type: "replace_reference_pdf", underlayId: second, source: { ...source, page: 2, sourceDigest: changed } });
  expect(row(replaced)?.status).toBe("stale");
  expect(row(replaced)?.crossPageArea).toEqual(row(accepted)?.crossPageArea);
  expect(freezeQuantityHandoff(report)).toBe(frozen);
});

it("refuses duplicate observations, changed digests and dimensions, older peers and nonaccepted or ambiguous component pages", () => {
  const start = ready();
  for (const observedPages of [
    [observe[0], observe[0]],
    [observe[0], { ...observe[1], digest: changed }],
    [observe[0], { ...observe[1], pageSize: firstSize }],
  ] as const) expect(tryCommit(start, { ...record, observedPages: [...observedPages] })).toMatchObject({ ok: false });
  expect(tryCommit(start, record, (f) => f !== CROSS_PAGE_REFERENCE_AREA_FEATURE)).toMatchObject({ ok: false, message: expect.stringMatching(/does not store PDF areas across pages/) });
  for (const bad of [ready({ secondPage: 1 }), ready({ secondDigest: changed }),
    ready({ acceptSecond: false }), ready({ secondFormat: "image" }),
    ready({ firstDigest: digest.replace("sha256", "preview-sha256"), secondDigest: digest.replace("sha256", "preview-sha256") })]) {
    expect(tryCommit(bad, record)).toMatchObject({ ok: false });
  }
  expect(view(start).referenceMeasurements).toHaveLength(1);
});

it("requires both fresh observations at acceptance, and never promotes one verified page to a verified receipt", () => {
  const pending = commit(ready(), record);
  expect(tryCommit(pending, { ...accept, observedPages: undefined, observedDigest: digest }).ok).toBe(false);
  expect(tryCommit(pending, { ...accept, observedPages: [observe[0], { ...observe[1], digest: changed }] }).ok).toBe(false);
  const rescaled = commit(pending, { type: "calibrate_underlay", underlayId: second, expectedDigest: digest, calibration: {
    method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 3000,
  } });
  expect(tryCommit(rescaled, accept).ok).toBe(false);
  const accepted = commit(pending, accept);
  expect(row(accepted, { ...options, observedDigests: new Map([[first, digest]]) })?.status).toBe("unverified");
  expect(row(accepted, { ...options, observedPageSizes: new Map([[first, firstSize]]) })?.status).toBe("unverified");
  expect(row(accepted, { ...options, observedPageSizes: new Map([[first, firstSize], [second, firstSize]]) })?.status).toBe("stale");
  const omittedSection = commit(accepted, { type: "review_reference_measurement", underlayId: second, measurementId: "b", review: "omitted", note: "Wrong scope" });
  expect(row(omittedSection)?.status).toBe("stale");
  const deletedPage = commit(accepted, { type: "delete_underlays", underlayIds: [second] });
  expect(row(deletedPage)?.status).toBe("stale");
});


it("does not reconcile a composite and either of its already counted evidence rows separately", () => {
  const accepted = commit(commit(ready(), record), accept);
  const composite = { label: "Combined", reference: { underlayId: first, measurementId: "both" } };
  const pageA = { label: "First page", reference: { underlayId: first, measurementId: "a" } };
  const pageB = { label: "Second page", reference: { underlayId: second, measurementId: "b" } };
  const alone = quantityHandoff(accepted, { ...options, scope: [composite] });
  expect(alone.scope.map((r) => r.status)).toEqual(["covered"]);
  const separateOnly = quantityHandoff(accepted, { ...options, scope: [pageA, pageB] });
  expect(separateOnly.scope.map((r) => r.status)).toEqual(["covered", "covered"]);
  const both = quantityHandoff(accepted, { ...options, scope: [pageB, composite, pageA] });
  expect(both.scope.map((r) => [r.status, r.sharedPdfEvidence])).toEqual(Array(3).fill(["shared-evidence", true]));
  expect(both.modelQuantities).toEqual(alone.modelQuantities);
});
