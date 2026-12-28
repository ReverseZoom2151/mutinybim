// SPDX-License-Identifier: Apache-2.0
/**
 * Check rule severity by stage: the firm wants room labels that print on the same spot
 * to be a warning at review and an error before a sheet is issued. It stores those
 * floors once, and each check names the stage it runs at. A project may raise a
 * floor but not lower it: asking for less at issue is refused, in words.
 * The firm's setting is one staged edit: nothing is saved until the person approves the preview.
 */
import { building, checks, defineScript, documents, units } from "@permitzip/bim-script";

const RULE = "labels-collide-on-sheet";

const square = (x: number, y: number, w: number) => [
  { x: units.ft(x), y: units.ft(y) }, { x: units.ft(x + w), y: units.ft(y) },
  { x: units.ft(x + w), y: units.ft(y + w) }, { x: units.ft(x), y: units.ft(y + w) },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Make a check rule stricter at review and at issue");
    ctx.note({ publicNote: "The firm's floors for label collisions: a warning at review, an error at issue. A check that names no stage runs as before." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Room numbers of their own, so it also runs on a model that already has rooms (the Showcase).
    building.space(ctx, { level, number: "R-911", name: "Office", outline: square(2, 2, 12) });
    building.space(ctx, { level, number: "R-912", name: "Storage", outline: square(6, 6, 4) });
    const plan = documents.planView(ctx, { level, name: "Level 1 - Rule Stages Plan", scale: 48 });
    const sheet = documents.sheet(ctx, { number: "G-994", name: "CHECK RULE STAGES SAMPLE", discipline: "general" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(250) });

    checks.configureRules(ctx, {
      layer: "firm",
      rules: { [RULE]: { stages: { review: "warning", issue: "error" } } },
      note: "Sample firm standard",
    });

    // The same sample sheet checked at each stage, and with no stage.
    const severities = (stage?: "author" | "review" | "issue") => [...new Set(checks.clashes(ctx, {
      ruleset: "documents", ids: [sheet], onlyRules: [RULE], maxFindings: 100, ...(stage ? { stage } : {}),
    }).filter((f) => f.rule === RULE).map((f) => f.severity))];
    ctx.report("Label collisions by stage", { none: severities(), author: severities("author"), review: severities("review"), issue: severities("issue") });

    // A project can raise the firm's floor, never lower it.
    let refused = "";
    try {
      checks.configureRules(ctx, { layer: "project", rules: { [RULE]: { stages: { issue: "warning" } } } });
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }
    ctx.report("A project asking for less at issue", refused);

    const rule = checks.rules(ctx, { ids: [RULE], stage: "issue" })[0];
    ctx.report("The rule at issue", rule && { id: rule.id, defaultSeverity: rule.defaultSeverity, severity: rule.severity, stages: rule.stages, setBy: rule.setBy });
  },
});
