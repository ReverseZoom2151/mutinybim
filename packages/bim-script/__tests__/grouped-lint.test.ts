/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, type ModelState, type Opening, type Revision } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-lint";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checks, defineScript, evaluateClashes, jsonBytes, routes, runScript, sliceModel, units, type GroupedLintOptions, type GroupedLintReport, type ScriptDefinition } from "../src";
import { evaluateGroupedLint } from "../src/grouped-lint";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "lint", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const ft = units.ft;
      const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
      for (const [label, height] of [["Ground", 0], ["Upper", 15]] as const) {
        const level = building.level(ctx, { name: label, elevation: ft(height) });
        const size = routes.rect(units.in(20), units.in(12));
        routes.along(ctx, { level, domain: "duct", size, system: { id: `supply-${label}`, kind: "supply_air" }, height: ft(9), points: [at(2, 10), at(28, 10)] });
        routes.along(ctx, { level, domain: "duct", size, system: { id: `return-${label}`, kind: "return_air" }, height: ft(9), points: [at(15, 2), at(15, 18)] });
      }
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The lint fixture did not build.");
  return built;
}

async function run(model: ModelState, ids: string[], options: GroupedLintOptions): Promise<GroupedLintReport> {
  const script = defineScript({
    kind: "layout",
    reads: { ids },
    parameters: {},
    run(ctx) { ctx.report("Grouped lint findings", checks.groupedClashReport(ctx, options)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's reports.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No grouped lint report.");
  return result as GroupedLintReport;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("groups the same actual lint instances by rule and level without changing severity or findings", async () => {
  const result = await run(model, Object.keys(model.elements), { ruleset: "default" });
  const instances = evaluateClashes(model, { ruleset: "default" });
  expect(result).toMatchObject({ modelCoverage: "complete_native_model", linkedModels: "excluded", total: instances.length, omittedFindings: 0, omittedGroups: 0 });
  expect(result.groups.filter((g) => g.rule === "clash-hard").sort((a, b) => a.level.localeCompare(b.level))).toMatchObject([
    { count: 1, bySeverity: { error: 1 }, level: "Ground" },
    { count: 1, bySeverity: { error: 1 }, level: "Upper" },
  ]);
  expect(result.groups.reduce((n, g) => n + g.count, 0)).toBe(instances.length);
  for (const g of result.groups) {
    const raw = instances.filter((f) => f.rule === g.rule && f.at.level === g.level);
    expect(g.count).toBe(raw.length);
    expect(g.bySeverity).toEqual({
      error: raw.filter((f) => f.severity === "error").length,
      warning: raw.filter((f) => f.severity === "warning").length,
      info: raw.filter((f) => f.severity === "info").length,
    });
    expect(g.sample?.id).toBe(raw[0]?.id);
  }
});

it("distinguishes actual invocations from skipped and unavailable rules", async () => {
  const result = await run(model, Object.keys(model.elements), { skipRules: ["clash-hard"] });
  expect(result.groups.some((g) => g.rule === "clash-hard")).toBe(false);
  const check = (rule: string) => result.coverage.rules.find((r) => r.rule === rule);
  expect(check("clash-hard")).toMatchObject({ status: "skipped", reason: "disabled" });
  expect(check("clash-soft")).toMatchObject({ status: "checked", subjects: 4 });
  expect(result.coverage.rules.some((r) => r.status === "skipped" && r.reason === "outside_ruleset")).toBe(true);
  expect(result.coverage.rules.some((r) => r.status === "skipped" && r.reason === "no_targets")).toBe(true);
  expect(result.coverage.unsupported).toBeGreaterThan(0);
  expect(result.coverage.rules.some((r) => r.status === "unsupported" && r.reason.includes("ceiling"))).toBe(true);
  expect(result.coverage.checked + result.coverage.skipped + result.coverage.unsupported)
    .toBe(result.coverage.rules.length + result.coverage.omittedRules);
});

it("never labels an incomplete script slice a complete model", async () => {
  const selected = Object.values(model.elements).find((el) => el.kind === "run_segment")?.id;
  if (!selected) throw new Error("No run fixture.");
  const result = await run(model, [selected], {});
  expect(result.modelCoverage).toBe("script_slice_only");
  expect(result.linkedModels).toBe("excluded");
  expect(result.groups.some((g) => g.rule === "clash-hard")).toBe(false);
});

it("keeps exact counts when detailed groups and rule evidence do not fit", () => {
  const rules: RuleDef[] = Array.from({ length: 60 }, (_, i) => ({
    id: `group-${i}`, version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"],
    title: "Test", severity: "warning",
    run(ctx, el) {
      ctx.emit({ rule: `group-${i}`, severity: "warning", elementIds: [el.id], at: { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Warning".repeat(12) });
    },
  }));
  rules.push({
    id: "unsupported-long-reason", version: 1, pack: "coordination", scope: "element", title: "Not available", severity: "info",
    available: () => "😀".repeat(5000), run() { throw new Error("Unavailable rule ran."); },
  });
  const report = evaluateGroupedLint(model, {}, true, rules);
  expect(report.total).toBe(240);
  expect(report.groups.length).toBeLessThan(120);
  expect(report.groups.length + report.omittedGroups).toBe(120);
  expect(report.omittedFindings + report.groups.reduce((sum, group) => sum + group.count, 0)).toBe(240);
  expect(report.coverage).toMatchObject({ checked: 60, unsupported: 1, skipped: 0 });
  expect(report.coverage.rules.length + report.coverage.omittedRules).toBe(61);
  expect(jsonBytes([{ label: "Grouped lint findings", value: report }])).toBeLessThan(16 * 1024);
  const seen: string[] = [];
  let after: { readonly receipt: string; readonly offset: number } | undefined;
  do {
    const page = evaluateGroupedLint(model, { page: { ...(after ? { after } : {}) } }, true, rules).page;
    if (page?.status !== "available") throw new Error("Missing bounded page.");
    seen.push(...page.findings.map((f) => f.id));
    after = page.next;
  } while (after);
  expect(seen).toHaveLength(240);
  expect(new Set(seen).size).toBe(240);
});

it("paginates exact native offenders in stable order after serializing and reloading the same model", async () => {
  const ids = Object.keys(model.elements);
  const first = await run(model, ids, { ruleset: "default", page: { limit: 1 } });
  if (first.page?.status !== "available" || !first.page.next) throw new Error("Missing first page.");
  const reloaded = JSON.parse(JSON.stringify(model)) as ModelState;
  expect((await run(reloaded, ids.reverse(), { ruleset: "default", page: { limit: 1 } })).page).toEqual(first.page);
  const cursor = first.page.next;
  const second = await run(reloaded, ids, { ruleset: "default", page: { limit: 1, after: cursor } });
  if (second.page?.status !== "available") throw new Error("Missing next page.");
  const expected = evaluateClashes(model, { ruleset: "default" });
  expect([...first.page.findings, ...second.page.findings]).toMatchObject(expected.slice(0, 2).map((f) => ({
    id: f.id, rule: f.rule, at: f.at, elements: f.elementIds,
  })));
  const ground = await run(model, ids, { ruleset: "default", page: { group: { rule: "clash-hard", level: "Ground" } } });
  expect(ground.page).toMatchObject({ status: "available", total: 1, findings: [{ rule: "clash-hard", at: { level: "Ground" } }] });
  expect((await run(model, ids, { ruleset: "default", page: { group: { rule: "clash-hard", level: "Ground" }, after: cursor } })).page)
    .toEqual({ status: "stale_cursor" });
  expect((await run({ ...model, revision: 10 as Revision }, ids, { ruleset: "default", page: { after: cursor } })).page)
    .toEqual({ status: "stale_cursor" });
  expect((await run(model, ids, { ruleset: "default", skipRules: ["clash-hard"], page: { after: cursor } })).page)
    .toEqual({ status: "stale_cursor" });
});

it("counts a finding emitted twice in opposite offender order only once", () => {
  const runs = Object.values(model.elements).filter((el) => el.kind === "run_segment");
  const rule: RuleDef = {
    id: "duplicated", version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"], title: "Test", severity: "warning",
    run(ctx, el) {
      const pair = el.id === runs[0]?.id ? [runs[0]!.id, runs[1]!.id] : [runs[1]!.id, runs[0]!.id];
      ctx.emit({ rule: "duplicated", severity: "warning", elementIds: pair, at: { level: "Ground", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Duplicate report" });
    },
  };
  const report = evaluateGroupedLint(model, { page: { limit: 1 } }, true, [rule]);
  expect(report).toMatchObject({ total: 1, groups: [{ count: 1 }], page: { status: "available", total: 1, findings: [{ elements: [runs[0]!.id, runs[1]!.id].sort() }] } });
  expect(report.page).not.toHaveProperty("next");
});

it("does not mistake an unread native opening host or a time cutoff for a clean model", () => {
  const opening: Opening = {
    id: asElementId("missing-host-opening"), kind: "opening", version: 1, authoredRev: {},
    openingType: "door", mark: "D-1", hostId: asElementId("absent-wall"),
    width: 900, height: 2100, offset: 450, position: { x: 450, y: 0 },
  };
  const dangling: ModelState = { ...model, elements: { ...model.elements, [opening.id]: opening } };
  expect(evaluateGroupedLint(dangling, { page: {} }, true, [])).toMatchObject({
    evaluation: "finished", coverageStatus: "partial", total: 0, coverage: { unreadOpeningHosts: 1 },
  });

  const clock = jest.spyOn(performance, "now");
  let time = 0;
  clock.mockImplementation(() => time += 5);
  try {
    expect(evaluateGroupedLint(model, { budgetMs: 11, page: {} }, true)).toMatchObject({
      evaluation: "time_budget_exceeded", coverageStatus: "partial", total: null, groups: [],
      page: { status: "time_budget_exceeded" }, coverage: { checked: 0, partial: expect.any(Number) },
    });
  } finally { clock.mockRestore(); }
});

it("never silently drops an oversized offender from an otherwise bounded page", () => {
  const rule: RuleDef = {
    id: "too-many-ids", version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"], title: "Test", severity: "warning",
    run(ctx) {
      ctx.emit({ rule: "too-many-ids", severity: "warning", elementIds: Array.from({ length: 140 }, (_, i) => `synthetic-long-element-id-${i}`),
        at: { level: "Ground", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Too many IDs to fit" });
    },
  };
  const report = evaluateGroupedLint(model, { page: {} }, true, [rule]);
  expect(report).toMatchObject({ total: 1, page: { status: "oversized_finding", findingId: expect.stringMatching(/^too-many-ids:/) } });
  expect(jsonBytes(report)).toBeLessThan(16 * 1024);
});
