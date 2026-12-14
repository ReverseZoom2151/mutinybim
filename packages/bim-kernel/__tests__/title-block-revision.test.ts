/**
 * @jest-environment node
 *
 * A sheet's title block shows the sheet's own issue revision, not the model's
 * save counter. Before, a brand-new sheet read "Rev 177" (QA, Oct 25): the
 * number of saves to the whole model, which means nothing on paper.
 */
import { checkedTitleLabels, titleLabels } from "../src/drawing/title-labels";
import { documentFieldValue } from "../src/document-fields";
import { commandSchema, DEFAULT_SETTINGS, buildSheetSceneFor, executeCommand, type Command, type ModelState } from "../src";

function build(commands: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "tb", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of commands) {
    const r = executeCommand(m, c);
    if (!r.ok) throw new Error(r.error.message);
    m = { ...r.model, revision: (m.revision + 50) as ModelState["revision"] };
  }
  return m;
}

const texts = (m: ModelState) => buildSheetSceneFor(m, "s-1", { projectName: "P" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

describe("title block revision", () => {
  it("says NOT ISSUED on a sheet never issued, whatever the model's revision", () => {
    const m = build([{ type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Plan" }]);
    expect(m.revision).toBeGreaterThan(0);
    expect(texts(m)).toEqual(expect.arrayContaining(["REVISION", "NOT ISSUED"]));
    expect(texts(m).some((t) => /^Rev \d+$/.test(t))).toBe(false);
  });

  it("shows the sheet's latest issue revision once it has one", () => {
    const m = build([
      { type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Plan" },
      { type: "set_sheet_properties", sheetId: "s-1", revisions: [{ number: "0", date: "2026-10-01", description: "Permit" }, { number: "1", date: "2026-10-20", description: "Comments" }] },
    ]);
    expect(texts(m)).toEqual(expect.arrayContaining(["REVISION"]));
    const i = texts(m).indexOf("REVISION");
    expect(texts(m)[i + 1]).toBe("1");
  });
});

it("keeps authored fields, distinct revision labels and field conflicts scoped to the sheet", () => {
  const commands: Command[] = [
    { type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Plan", fields: { project_name: "PROJECT", custom_key: "North" } },
    { type: "set_sheet_properties", sheetId: "s-1", titleBlockLocale: "fr" },
    { type: "set_sheet_properties", sheetId: "s-1", revisions: [{ number: "1", date: "2026-12-01", description: "Review" }] },
  ];
  const m = build(commands);
  expect(texts(m)).toEqual(expect.arrayContaining(["PROJET", "PROJECT", "CUSTOM KEY", "North", "RÉVISIONS", "REVIEW", "M-101"]));
  expect(documentFieldValue(m.elements["s-1"]!, "doc.titleBlockLocale")).toBe("fr");
  const reset = build([...commands, { type: "set_sheet_properties", sheetId: "s-1", titleBlockLocale: null }]);
  expect(texts(reset)).toContain("SHEET NUMBER");
  expect(texts(reset)).not.toContain("N° DE FEUILLE");
  expect(commandSchema.safeParse({ type: "set_sheet_properties", sheetId: "s-1", titleBlockLocale: "xx" }).success).toBe(false);
});

it("rejects missing labels and lost, duplicated or renamed count placeholders", () => {
  expect(() => checkedTitleLabels({})).toThrow("Missing title block label");
  for (const oneHidden of ["hidden", "{n}", "{count}{count}"]) {
    expect(() => checkedTitleLabels({ ...titleLabels("fr"), oneHidden })).toThrow("placeholder");
  }
  const fields = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ["extra_" + i, "value"]));
  const m = build([{ type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Plan", titleBlock: "ansi_b_mutinybim", titleBlockLocale: "fr", fields }]);
  expect(texts(m)).toContainEqual(expect.stringMatching(/^\+\d+ CHAMPS MASQUÉS$/));
});
