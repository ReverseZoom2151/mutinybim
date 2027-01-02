/** @jest-environment node */
// G-974 (#5279 slice 5): the Showcase's synthetic two-storey scan and the surfaces, slabs and storeys its sheet prints.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SCAN_STOREYS_SHOWCASE_FILE, SCAN_STOREYS_SHOWCASE_LINK, SCAN_STOREYS_SHOWCASE_SHEET, showcaseScanStoreysFit, syntheticTwoStoreyLas } from "../src/seed";
import { showcaseScanStoreysRows, showcaseScanStoreysSheet } from "../src/seed/showcase-scan-storeys";

it("is the fixture file byte for byte, under the digest the link names", () => {
  const fixture = new Uint8Array(readFileSync(resolve(__dirname, "../../bim-script/examples/fixtures", SCAN_STOREYS_SHOWCASE_FILE)));
  expect(Buffer.from(syntheticTwoStoreyLas()).equals(Buffer.from(fixture))).toBe(true);
  expect(`sha384:${createHash("sha384").update(fixture).digest("hex")}`).toBe(SCAN_STOREYS_SHOWCASE_LINK.digest);
});

it("finds four surfaces, three slabs and two storeys in the synthetic scan", () => {
  const fit = showcaseScanStoreysFit();
  if (fit.status !== "fitted") throw new Error(fit.detail);
  expect(fit.surfaces).toHaveLength(4);
  expect(fit.slabs.map((s) => s.thicknessFrom)).toEqual(["stated_bottom", "paired", "stated_top"]);
  expect(fit.storeys.map((t) => t.levelElevationMm)).toEqual([expect.closeTo(0, -1), expect.closeTo(3050, -1)]);
});

it("prints every surface, slab and storey on G-974", () => {
  const rows = showcaseScanStoreysRows();
  expect([rows.surfaces.length, rows.slabs.length, rows.storeys.length]).toEqual([4, 3, 2]);
  expect(rows.slabs[0]).toMatchObject({ thickness: "300", from: "Stated (bottom slab)" });
  expect(rows.slabs[2]).toMatchObject({ thickness: "400", from: "Stated (top slab)" });
  const cmds = showcaseScanStoreysSheet(["L1", "L2"]);
  expect(cmds.find((c) => c.type === "create_sheet")).toMatchObject({ sheetId: SCAN_STOREYS_SHOWCASE_SHEET, number: "G-974" });
  expect(cmds.filter((c) => c.type === "place_viewport")).toHaveLength(4);
  expect(cmds.find(c => c.type === "create_view" && c.viewId === "view-g974-slab-section")).toMatchObject({
    viewType: "section", props: { hiddenElementIds: ["L1", "L2"] },
  });
  const fit = showcaseScanStoreysFit();
  if (fit.status !== "fitted") throw new Error(fit.detail);
  fit.slabs.forEach((slab, i) => {
    const elementId = `g974-slab-${i + 1}`;
    expect(cmds.find(c => c.type === "create_element" && c.elementId === elementId)).toMatchObject({
      kind: "slab", size: { thicknessMm: slab.thicknessMm },
    });
    expect(cmds.find(c => c.type === "set_element_placement" && c.elementId === elementId)).toMatchObject({
      placement: { vertical: "top", offsetMm: slab.topMm, outline: slab.outlineMm.map(p => ({ x: p.x + 1_940_000, y: p.y + 1_315_000 })) },
    });
  });
});
