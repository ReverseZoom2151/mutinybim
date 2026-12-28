// SPDX-License-Identifier: Apache-2.0
import { bcfFindingTopicGuidIn, bcfFindingTopicPlans, preferredIfcGlobalId, projectNamespace, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet, withDefaultModelStatePacks, type PackSet } from "@permitzip/bim-kernel/packs";
import { GroupedLintOptionsError, LINT_PAGE_MAX, evaluateGroupedLint, type LintFindingRow } from "@permitzip/bim-lint";

/**
 * `architecture.bcf_clash_topics` as a live block (#2273): the first findings
 * of one rule on one level (by default the hard clashes on Level 2) as the
 * BCF 3.0 topics the `bcf` export writes for them: the topic GUID (made from
 * the finding id in the model's project namespace), title, type, priority and
 * each element's IFC GlobalId. The findings are the same coordination pass
 * `checks.clashes` and the grouped report run, worked out on every read, so
 * a sheet holding the block follows the model.
 *
 * The GlobalIds follow the kernel's rule, which the IFC export writes; the
 * camera is the file's own and isn't printed.
 */

export const BCF_CLASH_TOPICS_SHEET_ID = "architecture.bcf_clash_topics";

const DEFAULT = { rule: "clash-hard", level: "Level 2", limit: 5 } as const;

const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

interface SheetOptions { readonly rule: string; readonly level: string; readonly limit: number }

function optionsOf(raw: Readonly<Record<string, unknown>> | undefined): SheetOptions | { readonly refused: string } {
  const o = raw ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "rule" && k !== "level" && k !== "limit");
  if (unknown.length > 0) return { refused: `The BCF clash topics block takes rule, level and limit; ${unknown.join(", ")} is not one of them.` };
  const rule = o.rule ?? DEFAULT.rule;
  const level = o.level ?? DEFAULT.level;
  if (typeof rule !== "string" || !rule.trim()) return { refused: "rule is a coordination rule id." };
  if (typeof level !== "string" || !level.trim()) return { refused: "level is a level name." };
  const limit = o.limit ?? DEFAULT.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LINT_PAGE_MAX) return { refused: `limit is a whole number from 1 to ${LINT_PAGE_MAX}.` };
  return { rule, level, limit };
}

/** One lint pass per model and options: a redraw of an unchanged model reads it again. */
const memo = new WeakMap<ModelState, Map<string, { readonly packs: PackSet; readonly rows: readonly LintFindingRow[]; readonly total: number }>>();
let drawing = false;

function rowsOf(model: ModelState, o: SheetOptions): { readonly rows: readonly LintFindingRow[]; readonly total: number } {
  return withDefaultModelStatePacks(model, () => {
    const packs = activePackSet();
    const key = JSON.stringify([o.rule, o.level, o.limit]);
    const hit = memo.get(model)?.get(key);
    if (hit && hit.packs === packs) return hit;
    const read = evaluateGroupedLint(model, { ruleset: "coordination", page: { group: { rule: o.rule, level: o.level }, limit: o.limit } }, true);
    const page = read.page?.status === "available" ? read.page : undefined;
    const value = { packs, rows: page?.findings ?? [], total: page?.total ?? 0 };
    let byKey = memo.get(model);
    if (!byKey) memo.set(model, byKey = new Map());
    const oldest = byKey.keys().next();
    if (byKey.size >= 4 && !oldest.done) byKey.delete(oldest.value);
    byKey.set(key, value);
    return value;
  });
}

export function bcfClashTopicsSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = optionsOf(request.options);
  if ("refused" in o) return o;
  if (drawing) return { refused: "The clash check is already drawing the sheets. Open this block separately to read its topics." };
  let read: { readonly rows: readonly LintFindingRow[]; readonly total: number };
  drawing = true;
  try {
    read = rowsOf(model, o);
  } catch (error) {
    // not skipped: invalid settings are reported on the sheet.
    if (error instanceof GroupedLintOptionsError) return { refused: error.message };
    throw error;
  } finally {
    drawing = false;
  }
  const ns = projectNamespace(model.modelId || "model");
  const plans = read.rows.length > 0 ? bcfFindingTopicPlans(model, read.rows.map((r) => ({ id: r.id, rule: r.rule, severity: r.severity, message: r.message, elementIds: r.elements, level: r.level }))) : [];
  const rows = plans.map((p, i) => [
    String(i + 1),
    bcfFindingTopicGuidIn(ns, p.findingId),
    printable(p.title),
    `${p.topicType}, ${p.priority}`,
    [
      ...p.elementIds.map((id) => {
        const el = model.elements[id];
        return el ? `${id} ${preferredIfcGlobalId(el, ns)}` : id;
      }),
      ...p.missingElementIds.map((id) => `${id} (not in the model)`),
    ].join("; "),
  ]);
  return {
    template: BCF_CLASH_TOPICS_SHEET_ID,
    title: `${o.rule} on ${printable(o.level)} as BCF 3.0 topics: ${plans.length} of ${read.total}`,
    inputs: [{ key: "total", label: "Findings of this rule on this level", unit: "1", bind: { from: "typed", value: read.total }, basis: "the coordination rule set over the whole model, linked models not checked" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Same topics as the file", note: "documents.exportModel(ctx, { format: \"bcf\", findings }) with these findings from checks.clashes writes one topic per row, with this GUID and these GlobalIds." },
      { section: "The same topic next time", note: "The topic GUID is made from the finding id and the project, so sending the clash again updates the topic in the other tool." },
    ],
    sections: [{
      title: "Topics",
      headers: ["#", "Topic GUID", "Title", "Type, priority", "Elements and IFC GlobalIds"],
      rows: rows.length > 0 ? rows : [["-", "-", "(no findings of this rule on this level)", "-", "-"]],
    }],
    result: { key: "total", label: "Findings of this rule on this level" },
  };
}

export const BCF_CLASH_TOPICS_SHEET: CalcSheetTemplateRow = {
  id: BCF_CLASH_TOPICS_SHEET_ID,
  label: "Clashes as BCF 3.0 topics: one rule on one level, with topic GUIDs and IFC GlobalIds",
  discipline: "architecture",
  readsWholeModel: true,
  build: (model, request) => bcfClashTopicsSheetSpec(model, request),
};
