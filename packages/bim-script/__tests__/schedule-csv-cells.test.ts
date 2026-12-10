/**
 * @jest-environment node
 *
 * O08: supplied CSV values staged against a schedule's own editable columns.
 * Every line gets a status; only the chosen lines that match exactly one row
 * and read cleanly apply, through the same column writers as a typed cell
 * edit. Blank is not zero, a key on two lines applies on neither, mixed units
 * are read per line, a bare quantity without a unit is refused, and a column
 * that changes a whole type is refused for CSV lines.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, equipment, parts, runScript, sliceModel, units, type ScheduleCellEditResult, type ScheduleCsvCellsSpec, type ScheduleCsvLine, type ScriptDefinition } from "../src";
import { parseCsv } from "../src/schedule-csv";

const TYPE = "demo.supplied_box";
const EMPTY: ModelState = { modelId: "csv-cells", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const actorScope = { features: SERVER_FEATURES, pictures: false };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

async function setup(): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      const box = parts.part("Supplied box", { type: "Standard", category: "generic" });
      box.instanceParam("run_length", { label: "Run length", kind: "number", unit: "m" });
      box.instanceParam("note", { label: "Note", kind: "text" });
      box.param("rating", { label: "Rating", value: 5, unit: "kw" });
      box.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: box.build() }] });
      for (const [n, mark] of ["B-1", "B-2", "B-3", "B-4", "B-5"].entries()) equipment.place(ctx, { id: `p${n + 1}`, level, type: TYPE, at: { x: units.mm(1000 * n), y: units.mm(0) }, mark, values: { note: "original" } });
      // Two parts share a mark: a CSV line for it matches two rows.
      equipment.place(ctx, { id: "p6", level, type: TYPE, at: { x: units.mm(6000), y: units.mm(0) }, mark: "B-5", values: {} });
      documents.schedule(ctx, { id: "sched", name: "Box schedule", category: "generic", columns: ["mark", "run_length", "note", "rating"] });
    },
  });
  let model: ModelState | undefined;
  const checked = checkScriptOutput(EMPTY, await execute(EMPTY, script), { ...actorScope, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw new Error(`Cannot seed: ${JSON.stringify(checked).slice(0, 600)}`);
  return model;
}

async function stage(model: ModelState, spec: ScheduleCsvCellsSpec) {
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
    run(ctx) { ctx.report("CSV", documents.editScheduleCells(ctx, "sched", spec)); },
  });
  let result: Awaited<ReturnType<typeof execute>>;
  try {
    result = await execute(model, script);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (result.kind !== "edits") return { error: JSON.stringify(result) };
  const done = result.report?.[0]?.value as ScheduleCellEditResult;
  if (result.batches.length === 0) return { done, after: model };
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, result, { ...actorScope, onAfterEdits(m) { after = m; } });
  if (!checked.ok) return { error: JSON.stringify(checked) };
  return { done, after };
}

const CSV = [
  "Mark,Length,Unit,Note",
  "B-1,2.5,m,checked on site",
  "B-2,,m,",
  "B-3,96,in,second visit",
  "B-4,3,m,not chosen",
  "B-9,1,m,no such mark",
  "B-5,1,m,two parts",
  "B-2,4,m,again",
  "B-3x,7 furlongs,,bad unit",
].join("\r\n");

const SPEC: ScheduleCsvCellsSpec = {
  csv: CSV,
  match: { csv: "Mark", column: "mark" },
  columns: [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "note" }],
  apply: [2, 3, 4, 6, 7, 8],
};

const values = (m: ModelState | undefined, id: string) => (m?.elements[id] as unknown as { values: Record<string, unknown> }).values;
const line = (lines: readonly ScheduleCsvLine[] | undefined, n: number) => lines?.find((l) => l.line === n);

let model: ModelState;
beforeAll(async () => { model = await setup(); });

it("reads quoted CSV with commas, doubled quotes and line breaks, and keeps the file's line numbers", () => {
  expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"two\nlines",z\n')).toEqual({ rows: [
    { line: 1, fields: ["a", "b"] },
    { line: 2, fields: ["x, y", 'say "hi"'] },
    { line: 3, fields: ["two\nlines", "z"] },
  ] });
  expect(parseCsv('a,"open')).toMatch(/never closes/);
});

it("stages every line and applies only the chosen lines that match one row and read cleanly", async () => {
  const { done, after, error } = await stage(model, SPEC);
  expect(error).toBeUndefined();
  const lines = done?.csv?.lines;
  expect(done?.csv).toMatchObject({ basis: "supplied", csvHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
  expect(lines?.map((l) => [l.line, l.key, l.status])).toEqual([
    [2, "B-1", "applied"],
    [3, "B-2", "duplicate_key"],
    [4, "B-3", "applied"],
    [5, "B-4", "not_selected"],
    [6, "B-9", "no_row"],
    [7, "B-5", "several_rows"],
    [8, "B-2", "duplicate_key"],
    [9, "B-3x", "no_row"],
  ]);
  expect(done?.edited).toBe(2);
  expect(done?.csv?.counts).toMatchObject({ applied: 2, duplicate_key: 2, not_selected: 1, no_row: 2, several_rows: 1, invalid: 0 });
  // Original text and units survive in the receipt.
  expect(line(lines, 4)?.cells[0]).toEqual({ column: expect.any(String), supplied: "96", unit: "in", priorValue: null, status: "applies" });
  // Mixed units, each read as given: 2.5 m and 96 in.
  expect(values(after, "p1")).toMatchObject({ run_length: 2.5, note: "checked on site" });
  expect(values(after, "p3").run_length).toBeCloseTo(2.4384, 9);
  // Not chosen, duplicate, unmatched and two-row lines changed nothing.
  for (const id of ["p2", "p4", "p5", "p6"]) expect(values(after, id)).toEqual(values(model, id));
});

it("a blank cell is left alone, never zero; a line with only blanks applies nothing", async () => {
  const csv = "Mark,Length,Unit,Note\nB-1,,m,kept length\nB-4,,,\n";
  const { done, after } = await stage(model, { ...SPEC, csv, apply: [2, 3] });
  expect(line(done?.csv?.lines, 2)).toMatchObject({ status: "applied", cells: [{ supplied: "", status: "blank" }, { supplied: "kept length", status: "applies" }] });
  expect(line(done?.csv?.lines, 3)).toMatchObject({ status: "nothing_to_apply" });
  expect(values(after, "p1")).toEqual({ ...values(model, "p1"), note: "kept length" });
  expect(values(after, "p1")).not.toHaveProperty("run_length");
  expect(values(after, "p4")).toEqual(values(model, "p4"));
});

it("a quantity with no unit, or a unit of the wrong kind, makes its line invalid and nothing on it applies", async () => {
  const csv = "Mark,Length,Unit,Note\nB-1,2.5,,bare number\nB-3,2,kg,wrong kind\nB-4,10'-6\",,feet and inches\n";
  const { done, after } = await stage(model, { ...SPEC, csv, apply: [2, 3, 4] });
  expect(line(done?.csv?.lines, 2)).toMatchObject({ status: "invalid", cells: [{ status: "invalid", reason: expect.stringMatching(/Say which unit/) }, { status: "applies" }] });
  expect(line(done?.csv?.lines, 3)).toMatchObject({ status: "invalid" });
  expect(line(done?.csv?.lines, 4)).toMatchObject({ status: "applied" });
  expect(values(after, "p1")).toEqual(values(model, "p1"));
  expect(values(after, "p3")).toEqual(values(model, "p3"));
  expect(values(after, "p4").run_length).toBeCloseTo(3.2004, 9);
});

it("a column that changes the whole type is refused for CSV lines", async () => {
  const csv = "Mark,Rating\nB-1,9 kW\n";
  const { done, after } = await stage(model, { csv, match: { csv: "Mark", column: "mark" }, columns: [{ csv: "Rating", column: "rating" }], apply: [2] });
  expect(line(done?.csv?.lines, 2)).toMatchObject({ status: "invalid", cells: [{ status: "invalid", reason: expect.stringMatching(/changes more than this row/) }] });
  expect(after).toBe(model);
});

it("stops, in words, on a mapping it cannot read at all", async () => {
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Width", column: "run_length", unit: "m" }] })).error).toMatch(/no heading "Width"/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Length", column: "nope", unit: "m" }] })).error).toMatch(/no column "nope"/);
  expect((await stage(model, { ...SPEC, apply: [1] })).error).toMatch(/Line 1 is not a data line/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Note", column: "note", unit: "m" }] })).error).toMatch(/not a quantity column/);
});

it("reuses a reviewed source pin and identifies exactly which mapped columns and lines were selected", async () => {
  const { done } = await stage(model, SPEC);
  const csvHash = done?.csv?.csvHash ?? "";
  const pinned = await stage(model, { ...SPEC, expectedCsvHash: csvHash });
  expect(pinned.done?.csv?.mapping).toEqual({ match: SPEC.match, columns: SPEC.columns, selectedLines: SPEC.apply });
  expect((await stage(model, { ...SPEC, csv: CSV.replace("2.5", "2.6"), expectedCsvHash: csvHash })).error).toMatch(/does not match the reviewed SHA-256/);
});

it("refuses ambiguous CSV headings and duplicate destination mappings before staging any edit", async () => {
  expect((await stage(model, { ...SPEC, csv: CSV.replace("Mark,Length,Unit,Note", "Mark,Length,Unit,Length") })).error).toMatch(/More than one CSV column/);
  expect((await stage(model, { ...SPEC, columns: [SPEC.columns[0]!, { csv: "Length", column: "Run length", unitFrom: "Unit" }] })).error).toMatch(/already mapped/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Length", column: "run_length", unit: "m", unitFrom: "Unit" }] })).error).toMatch(/not both/);
});
