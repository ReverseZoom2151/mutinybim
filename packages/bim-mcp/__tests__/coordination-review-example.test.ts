/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { asRevision, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

it("creates an example handoff scope and portable ledger through the existing core script tools", async () => {
  const result = await runScriptThroughCoreTools({ modelId: "coordination-review-example", revision: asRevision(0),
    settings: DEFAULT_SETTINGS, elements: {}, connections: [] }, KIT_EXAMPLE_SOURCES["coordination-review"]!, {
    repoRoot: resolve(__dirname, "../../.."), apply: true,
  });
  expect(result).toMatchObject({ ok: true, stage: "bim_apply_output" });
  expect(result.preview?.report).toEqual(expect.arrayContaining([
    { label: "Review scope only", value: expect.objectContaining({ kind: "handoff_review_scope", targetDiscipline: "mechanical", approvalRequired: true,
      sheets: [expect.objectContaining({ number: "A-101" }), expect.objectContaining({ number: "M-301" })] }) },
    { label: "Unsigned source-to-decision ledger", value: expect.objectContaining({ schema: "source-reconciliation/v1",
      rounds: [expect.objectContaining({ id: "sample-round-1", missingStages: [], decisions: [expect.objectContaining({ value: 1000, signature: "not_signed" })] })] }) },
  ]));
  expect(Object.values(result.model.elements).filter((el) => el.kind === "sheet")).toHaveLength(2);
  expect(Object.values(result.model.elements).filter((el) => el.kind === "question")).toHaveLength(1);
}, 120_000);
