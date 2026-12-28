/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-929 shows an area recorded on a linked PDF page as two outlines less a shaft. This checks the
 * sheet's table against the quantity handoff on the seeded model, and runs the reference-area-deductions example on
 * the Showcase so the sheet and the script kit cannot drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, quantityHandoff, REFERENCE_AREA_DEDUCTIONS_FEATURE, REFERENCE_MEASUREMENTS_FEATURE, type DrawingUnderlay } from "@permitzip/bim-kernel";
import {
  REFERENCE_AREA_DIGEST, REFERENCE_AREA_MEASUREMENT, REFERENCE_AREA_SHEET, REFERENCE_AREA_TABLE, REFERENCE_AREA_UNDERLAY, referenceAreaRows,
} from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { runScript, sliceModel } from "../src";
import example from "../examples/reference-area-deductions";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("G-929's table is the handoff row of two wings less the shaft, accepted against the page's digest", () => {
  const model = showcase();
  expect(model.elements[REFERENCE_AREA_SHEET]?.kind).toBe("sheet");
  const page = model.elements[REFERENCE_AREA_UNDERLAY] as DrawingUnderlay;
  const row = page.referenceMeasurements?.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(row?.otherOutlines).toHaveLength(1);
  expect(row?.deductions).toHaveLength(1);
  const handed = quantityHandoff(model, { observedDigests: new Map([[REFERENCE_AREA_UNDERLAY, REFERENCE_AREA_DIGEST]]) })
    .pdfMeasurements.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(handed).toMatchObject({ status: "accepted", kind: "area" });
  expect(handed?.gross).toBeCloseTo(200);
  expect(handed?.deducted).toBeCloseTo(6);
  expect(handed?.value).toBeCloseTo(194);
  const table = model.elements[REFERENCE_AREA_TABLE];
  const rows = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined)?.props?.scheduleV2?.source?.rows;
  expect(rows).toEqual(referenceAreaRows(model));
  expect(rows).toEqual(expect.arrayContaining([
    { item: "Outlines' area (gross)", value: "200.00 m²" }, { item: "Deducted", value: "6.00 m²" }, { item: "Net area", value: "194.00 m²" },
    { item: "Review", value: "accepted: Wings and shaft checked against the page's dimensions." },
  ]));
});

it("the example records the same area as one pending measurement", async () => {
  const model = showcase();
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], [REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_AREA_DEDUCTIONS_FEATURE]), values: {}, scriptHash: "sha256:g929" });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.report?.[0]?.value).toEqual({ outlines: 2, deductions: 1, grossM2: 200, deductedM2: 6, netM2: 194, review: "pending" });
  const sent = JSON.stringify(out.batches);
  expect(sent.match(/"type":"record_reference_measurement"/g)).toHaveLength(1);
  expect(sent).toContain('"deductions":[[{"x":40,"y":40}');
});

it("marks the accepted row stale when the page is rescaled", () => {
  const unlocked = executeCommand(showcase(), { type: "edit_underlay", underlayId: REFERENCE_AREA_UNDERLAY, locked: false });
  if (!unlocked.ok) throw new Error(unlocked.error.message);
  const rescaled = executeCommand(unlocked.model, {
    type: "calibrate_underlay", underlayId: REFERENCE_AREA_UNDERLAY,
    calibration: { method: "two_points", a: { x: 20, y: 8 }, b: { x: 120, y: 8 }, distanceMm: 12_000 },
  });
  if (!rescaled.ok) throw new Error(rescaled.error.message);
  const handed = quantityHandoff(rescaled.model, { observedDigests: new Map([[REFERENCE_AREA_UNDERLAY, REFERENCE_AREA_DIGEST]]) })
    .pdfMeasurements.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(handed?.status).toBe("stale");
});
