/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { buildSheetSceneFor, elementsOfKind, sceneToSvg } from "@permitzip/bim-kernel";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";
import { starterModel } from "../src/local";

test("the script-first consultant report includes the local elapsed time but no private terms or edits", async () => {
  const model = starterModel("calendar-elapsed-proof");
  const source = kitExample("audience-calendar-review")?.source;
  if (!source) throw new Error("Missing calendar example.");
  const result = await runScriptThroughCoreTools(model, source, {
    repoRoot: resolve(__dirname, "../../.."), apply: false, values: { preview_sample_sheet: false },
  });
  expect(result.preview).toMatchObject({ status: "reported", report: [{
    label: "Consultant dates for review", value: { dates: expect.arrayContaining([expect.objectContaining({
      id: "clock", outcome: { status: "resolved-instant", date: "2027-03-15", localTime: "00:30:00.000", utcOffset: "-04:00",
        instantUtc: "2027-03-15T04:30:00.000Z", timeZone: "America/New_York" },
    })]) },
  }] });
  expect(JSON.stringify(result.preview)).not.toContain("practice-main-agreement");
  expect(result.model).toEqual(model);
}, 120_000);


test("the approved synthetic consultant sheet renders the clock and excludes the owner's private date", async () => {
  const model = starterModel("calendar-elapsed-sheet");
  const source = kitExample("audience-calendar-review")?.source;
  if (!source) throw new Error("Missing calendar example.");
  const result = await runScriptThroughCoreTools(model, source, { repoRoot: resolve(__dirname, "../../.."), apply: true });
  expect(result.applied).toMatchObject({ status: "saved" });
  const sheet = elementsOfKind(result.model.elements, "sheet").find(({ number }) => number === "G-702");
  if (!sheet) throw new Error(JSON.stringify(result.preview));
  const svg = sceneToSvg(buildSheetSceneFor(result.model, sheet.id, { projectName: "Synthetic consultation" }));
  const visible = svg.replace(/\u00a0/gu, " ");
  expect(visible).toContain("2027-03-15 00:30:00.000 UTC-04:00");
  expect(visible).not.toContain("2027-02-26");
  expect(visible).not.toContain("Internal owner deadline");
}, 120_000);
