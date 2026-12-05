import {
  asElementId, CROSS_SOURCE_REFERENCE_AREA_FEATURE, quantityHandoff, takeoffTotals,
  type Command, type CrossSourceAreaRegistration, type DrawingUnderlay, type ModelState,
} from "../src";
import { MAX_ALIGNED_AREA_EDGES, unionOfRegisteredAreas } from "../src/spaces/reference-area-union";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const level = asElementId("lvl-1");
const pageSize = { x: 100, y: 80 };
const pages = [
  { underlayId: asElementId("pdf-a"), ref: "floor", digest: "sha256:" + "3".repeat(64), origin: { x: 0, y: 0 }, scale: 100, w: 30, h: 20 },
  { underlayId: asElementId("pdf-b"), ref: "annex", digest: "sha256:" + "4".repeat(64), origin: { x: 2_000, y: 0 }, scale: 50, w: 40, h: 40 },
  { underlayId: asElementId("pdf-c"), ref: "detail", digest: "sha256:" + "5".repeat(64), origin: { x: 1_500, y: 500 }, scale: 200, w: 5, h: 5 },
] as const;
const source = (page: typeof pages[number], digest = page.digest, ref = page.ref) =>
  ({ format: "pdf", provider: "local", ref, name: ref, page: 1, sourceDigest: digest } as const);
const observations = pages.map(({ underlayId, digest }) => ({ underlayId, digest, pageSize }));
const primary = pages[0].underlayId;
const registration = {
  modelAnchors: [{ x: 2_500, y: 1_000 }, { x: 3_000, y: 1_500 }], toleranceMm: 0.05,
  pages: pages.map(({ underlayId, origin, scale }) => ({ underlayId,
    points: [{ x: (2_500 - origin.x) / scale, y: (1_000 - origin.y) / scale }, { x: (3_000 - origin.x) / scale, y: (1_500 - origin.y) / scale }],
  })),
} satisfies CrossSourceAreaRegistration;
const record = {
  type: "record_cross_source_reference_area", measurementId: "composed", label: "Reviewed building extent",
  mode: "aligned_union", components: pages.map(({ underlayId }) => ({ underlayId, measurementId: "outline" })),
  observedPages: observations, registration,
} satisfies Command;
const accept = {
  type: "review_reference_measurement", underlayId: primary, measurementId: "composed", review: "accepted",
  observedPages: observations, note: "Sources reopened and the shared controls agree.",
} satisfies Command;

function ready(revisionAlias = false, differentLevel = false): ModelState {
  let m = threeOffices();
  const secondLevel = asElementId("other-level");
  if (differentLevel) m = commit(m, { type: "create_level", levelId: secondLevel, name: "Upper level", elevationMm: 3_000 });
  for (const [i, page] of pages.entries()) {
    const ref = revisionAlias && i === 1 ? pages[0].ref : page.ref;
    m = commit(m, { type: "place_underlay", underlayId: page.underlayId, levelId: differentLevel && i === 1 ? secondLevel : level,
      source: source(page, page.digest, ref) });
    m = commit(m, { type: "calibrate_underlay", underlayId: page.underlayId, expectedDigest: page.digest,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 20, y: 0 }, distanceMm: page.scale * 20 },
      modelAt: page.origin });
    m = commit(m, { type: "record_reference_measurement", underlayId: page.underlayId, measurementId: "outline",
      label: ref, expectedDigest: page.digest, expectedMmPerUnit: page.scale,
      pageSize, kind: "area", points: box(0, 0, page.w, page.h),
      ...(i === 0 ? { deductionPoints: box(10, 5, 10, 10) } : {}) });
    m = commit(m, { type: "review_reference_measurement", underlayId: page.underlayId, measurementId: "outline",
      observedDigest: page.digest, review: "accepted", note: "Original outline verified." });
  }
  return m;
}

const options = {
  observedDigests: new Map<string, string>(observations.map(({ underlayId, digest }) => [underlayId, digest])),
  observedPageSizes: new Map<string, typeof pageSize>(observations.map(({ underlayId }) => [underlayId, pageSize])),
};
const row = (m: ModelState, opts = options) => quantityHandoff(m, opts).pdfMeasurements.find(({ id }) => id === "composed");

it("keeps all three pinned original scopes and deducts only overlap independently proved on one level", () => {
  const start = ready();
  const pending = commit(start, record);
  expect(row(pending)?.status).toBe("pending");
  const approved = commit(pending, accept);
  expect(row(approved)).toMatchObject({
    status: "accepted", value: 7.5, crossPageArea: { mode: "aligned_union", gross: 8, excluded: 0.5, net: 7.5, nonAdditive: true,
      alignment: { levelId: level, worstResidual: { value: 0, kind: "length" }, overlapRemoved: { value: 2.5, kind: "area" } },
      sections: pages.map(({ underlayId, digest, scale }) => ({ underlayId, source: { digest }, calibration: { mmPerUnit: scale } })),
    },
  });
  expect(takeoffTotals(approved.elements)).toEqual(takeoffTotals(start.elements));
  const mainPage = (approved.elements[primary] as DrawingUnderlay).referenceMeasurements?.[0];
  expect(mainPage).toEqual((start.elements[primary] as DrawingUnderlay).referenceMeasurements?.[0]);
  for (const { underlayId } of pages.slice(1)) expect(approved.elements[underlayId]).toEqual(start.elements[underlayId]);

  const separate = commit(commit(start, { ...record, mode: "separate_scope", registration: undefined }), accept);
  expect(row(separate)).toMatchObject({ status: "accepted", value: 10, crossPageArea: { gross: 11, excluded: 1, mode: "separate_scope" } });
  expect(row(separate)?.crossPageArea?.alignment).toBeUndefined();
});

it("refuses false file, revision, level, observed page and control matches", () => {
  const start = ready();
  expect(tryCommit(start, record, (feature) => feature !== CROSS_SOURCE_REFERENCE_AREA_FEATURE)).toMatchObject({ ok: false });
  expect(tryCommit(ready(true), record)).toMatchObject({ ok: false, message: expect.stringMatching(/revisions of the same PDF/) });
  const twoLevels = ready(false, true);
  expect(tryCommit(twoLevels, record)).toMatchObject({ ok: false, message: expect.stringMatching(/same saved model level/) });
  expect(tryCommit(twoLevels, { ...record, mode: "separate_scope", registration: undefined }).ok).toBe(true);
  expect(tryCommit(start, { ...record, components: [...record.components, record.components[1]!] })).toMatchObject({ ok: false, message: expect.stringMatching(/only once/) });
  expect(tryCommit(start, { ...record, observedPages: observations.slice(0, 2) }).ok).toBe(false);
  expect(tryCommit(start, { ...record, observedPages: observations.map((o, i) => i === 1 ? { ...o, digest: pages[0].digest } : o) }).ok).toBe(false);
  expect(tryCommit(start, { ...record, registration: undefined }).ok).toBe(false);
  expect(tryCommit(start, { ...record, registration: {
    ...registration, modelAnchors: [{ x: 2_505, y: 1_000 }, registration.modelAnchors[1]],
  } })).toMatchObject({ ok: false, message: expect.stringMatching(/misses the shared controls/) });
});

it("rechecks every source, its calibration and scope before acceptance and future handoffs", () => {
  const pending = commit(ready(), record);
  expect(tryCommit(pending, { ...accept, observedPages: observations.slice(1) }).ok).toBe(false);
  const approved = commit(pending, accept);
  const noLast = new Map(options.observedDigests);
  noLast.delete(pages[2].underlayId);
  expect(row(approved, { ...options, observedDigests: noLast })?.status).toBe("unverified");
  const currentPage = pages[2];
  const changed = commit(approved, { type: "replace_reference_pdf", underlayId: currentPage.underlayId,
    source: source(currentPage, "sha256:" + "6".repeat(64)) });
  expect(row(changed)?.status).toBe("stale");
  expect(row(changed)?.crossPageArea).toEqual(row(approved)?.crossPageArea);
  const shared = quantityHandoff(approved, { ...options, scope: [
    { label: "Combined", reference: { underlayId: primary, measurementId: "composed" } },
    { label: "Same component", reference: { underlayId: currentPage.underlayId, measurementId: "outline" } },
  ] });
  expect(shared.scope.map(({ status }) => status)).toEqual(["shared-evidence", "shared-evidence"]);
});

it("integrates overlap at an edge crossing that is not a vertex of either outline", () => {
  const first = { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }], deductions: [] };
  const second = { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], deductions: [] };
  expect(unionOfRegisteredAreas([first, second])).toEqual({ gross: 12, net: 12 });
  expect(unionOfRegisteredAreas([second, first])).toEqual({ gross: 12, net: 12 });
});

it("keeps excessive region detail unmeasured rather than returning an approximation", () => {
  const count = MAX_ALIGNED_AREA_EDGES + 1;
  const points = Array.from({ length: count }, (_, i) => {
    const angle = i * Math.PI * 2 / count;
    return { x: 10_000 * Math.cos(angle), y: 10_000 * Math.sin(angle) };
  });
  expect(unionOfRegisteredAreas([{ points, deductions: [] }])).toBeNull();
});
