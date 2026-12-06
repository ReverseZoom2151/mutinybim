/** @jest-environment node */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { starterModel } from "../src/cli";
import { runScriptThroughCoreTools, type CoreToolRun } from "../src/examples";

const root = resolve(__dirname, "../../..");
const source = KIT_EXAMPLE_SOURCES["exact-decision-evidence"] ?? "";
function report(result: CoreToolRun) {
  if (!result.ok) throw new Error(JSON.stringify(result.preview ?? result.checked));
  return (result.preview?.report as { value: Record<string, unknown> }[])[0]!.value;
}

it("reads the fifth evidence input after normal approval with no model or asset access", async () => {
  const initial = starterModel("exact-source-mcp");
  const setup = await runScriptThroughCoreTools(initial, source, { repoRoot: root, apply: true });
  expect(report(setup)).toMatchObject({ state: "found", basis: "working_preview", baseRevision: initial.revision });
  expect(setup.applied?.status).toBe("saved");
  expect(setup.model.revision).toBeGreaterThan(initial.revision);
  const reviewed = await runScriptThroughCoreTools(setup.model, source, { repoRoot: root, apply: false, acceptReports: true });
  const result = report(reviewed);
  expect(reviewed.preview).toMatchObject({ status: "reported", nothing_changed: true });
  expect(reviewed.applied).toBeNull();
  expect(reviewed.preview?.apply_with).toBeUndefined();
  expect(reviewed.model).toEqual(setup.model);
  const bytes = await readFile(resolve(root, "packages/bim-script/examples/fixtures/g19-synthetic-clearances.csv"));
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  expect(result).toEqual({ state: "found", basis: "model_revision", baseRevision: setup.model.revision,
    determinationId: "det-script-source-lookup", inputKey: "schedule.clearance",
    anchor: { assetRef: "g19-synthetic-clearances.csv", digest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } },
  });
  const noRevisionMatch = source.replace("expectedBaseRevision: ctx.model.revision", `expectedBaseRevision: ${initial.revision}`);
  const stale = await runScriptThroughCoreTools(setup.model, noRevisionMatch, { repoRoot: root, apply: false, acceptReports: true });
  expect(report(stale)).toMatchObject({ state: "unavailable", code: "stale_revision", baseRevision: setup.model.revision });
  expect(report(stale)).not.toHaveProperty("anchor");
}, 120_000);
