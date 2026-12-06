/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState, type Question } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

const id = asElementId("coordination-question");
const pdf = `sha256:${"a".repeat(64)}`;
const model: ModelState = {
  modelId: "coordination", revision: asRevision(4), settings: DEFAULT_SETTINGS, connections: [],
  elements: {
    [id]: {
      id, kind: "question", version: 4, authoredRev: {}, text: "Review the ceiling route.", number: "Q-1", type: "question", status: "open",
      askOf: "Mechanical review", askOfAuthor: { provider: "unsigned", subject: "reviewer", kind: "person" }, anchor: { elementIds: [] },
      evidence: [{ assetRef: "restricted-asset", reading: "direct", digest: pdf, locator: { kind: "pdf_page", page: 4 } }],
    } satisfies Question as unknown as BimElement,
  },
};

it("reports a saved assignment on a narrow read with no edits and no raw asset key", async () => {
  const script = defineScript({
    kind: "layout", reads: { ids: [id], kinds: ["question_answer"] }, parameters: {},
    run(ctx) { ctx.report("Named review", documents.reviewNamedQuestionAssignment(ctx, id)); },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "named-review" });
  expect(result).toMatchObject({ kind: "edits", steps: 0, report: [{ value: { status: "awaiting_response", request: { pdf: { page: 4, digest: pdf } } } }] });
  expect(JSON.stringify(result)).not.toContain("restricted-asset");
});

it("does not claim the response history is empty when the script omitted its read scope", async () => {
  const script = defineScript({
    kind: "layout", reads: { ids: [id] }, parameters: {},
    run(ctx) { documents.reviewNamedQuestionAssignment(ctx, id); },
  });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "bad-scope" })).rejects.toThrow(/reads\.kinds/);
});
