/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * The duplicate review note on Showcase G-023 states the counts the duplicate
 * checks find on the seed model, and prints clear of the sheet's other note.
 */
import { buildSheetSceneFor } from "@permitzip/bim-kernel";
import { DUPLICATE_PIPE_RULE, LintEngine, activeLintRules, readLintConfig } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";

const GAP_MM = 2;
const model = createShowcaseDemoModel("showcase-g023-duplicates-note");

it("the G-023 note matches what the duplicate checks find", () => {
  const engine = new LintEngine([...activeLintRules(), DUPLICATE_PIPE_RULE]);
  engine.build(model);
  const findings = engine.check({ config: readLintConfig({ ruleset: "coordination" }) });
  const footprints = findings.filter((f) => f.rule === "duplicate-footprint");
  const pipes = findings.filter((f) => f.rule === DUPLICATE_PIPE_RULE.id);
  const text = JSON.stringify(model.elements["note-g023-duplicates"]);
  expect(footprints).toHaveLength(12);
  expect(text).toContain("twelve footprint candidates");
  expect(pipes).toHaveLength(4);
  expect(text).toContain("Four same-service pipe pairs");
  expect(pipes.map((f) => f.message).join(" ")).toContain("dhw-main-s5 and dhw-riser-s1 overlap for 396 mm");
});

it("the G-023 note prints clear of the sheet's other note", () => {
  const scene = buildSheetSceneFor(model, "sheet-g023-audience", { projectName: "Showcase" });
  const blocks = scene.textBlocks ?? [];
  const printed = blocks.find((b) => b.itemId === "note-g023-duplicates");
  if (!printed) throw new Error("The duplicate review note does not print on G-023");
  const box = (b: typeof printed) => ({ minX: b.origin.x, minY: b.origin.y, maxX: b.origin.x + b.layout.width, maxY: b.origin.y + b.layout.height });
  const note = box(printed);
  expect(note.maxY).toBeLessThan(230);
  const hits = blocks.filter((b) => b !== printed).filter((b) => {
    const o = box(b);
    return o.minX < note.maxX + GAP_MM && o.maxX > note.minX - GAP_MM && o.minY < note.maxY + GAP_MM && o.maxY > note.minY - GAP_MM;
  });
  expect(hits.map((b) => b.itemId)).toEqual([]);
});
