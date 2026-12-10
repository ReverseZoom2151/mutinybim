import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { scriptReadsSchema } from "@permitzip/bim-library";
import { defineScript, runScript, sliceModel } from "../src";

/** SH-25: a script that drafts from the shared view only never runs on a slice carrying private notes. */
describe("reads: { sharedOnly: true }", () => {
  const model = createShowcaseDemoModel("shared-only-reads-test");
  const kinds = ["determination", "part_instance"];
  const script = defineScript({
    kind: "layout",
    reads: { kinds, sharedOnly: true },
    parameters: {},
    run(ctx) {
      ctx.report("notes", JSON.stringify(ctx.model.ofKind("determination")).includes("privateNote"));
    },
  });

  test("is a declared read the manifest keeps", () => {
    expect(scriptReadsSchema.parse({ sharedOnly: true })).toEqual({ sharedOnly: true });
    expect(script.manifest.reads).toEqual({ kinds, sharedOnly: true });
  });

  test("runs on the outside view, and refuses a slice a host built with private notes before the script reads anything", async () => {
    const outside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: false });
    const ran = await runScript(script, { slice: outside, values: {}, scriptHash: "shared-only-outside" });
    expect(ran.report?.[0]?.value).toBe(false);

    const inside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: true });
    expect(JSON.stringify(inside)).toContain("privateNote");
    await expect(runScript(script, { slice: inside, values: {}, scriptHash: "shared-only-inside" }))
      .rejects.toThrow("drafts from the shared view only (reads: { sharedOnly: true }), but its model slice included private notes. Nothing was run.");
  });
  test("still strips stored notes if a host supplies private fields without declaring a private slice", async () => {
    const inside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: true });
    expect(JSON.stringify(inside)).toContain("privateNote");
    const mislabeled = { ...inside, includePrivateNotes: false };
    const ran = await runScript(script, { slice: mislabeled, values: {}, scriptHash: "shared-only-mislabeled" });
    expect(ran.report?.[0]?.value).toBe(false);
  });

});
