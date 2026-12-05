/** @jest-environment node */
import { DEFAULT_SETTINGS, sha256HexOf, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type ScriptDefinition,
  type SurveyBenchmarkFileReadback, type SurveyControlAttachmentSpec, type SurveyControlFileSpec, type SurveyControlResult, type SurveyControlSpec } from "../src";

const FEATURES = serverProtocol().features;
const SOURCE = { label: "Control handoff", crsCode: "LOCAL:1", horizontalDatum: "Yard Grid", verticalDatum: "Yard Datum", linearUnit: "m" } as const;
const CSV = "id,easting,northing,elevation\nCP-1,120.003,250.004,10.02\nE-ONLY,1,2,-0.5\nCP-2,130.23,260.31,9.82";
const BASE = { csv: CSV, select: "CP-2", source: SOURCE } as const;

const empty: ModelState = { modelId: "survey-sample", revision: 3 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function execute(model: ModelState, script: ScriptDefinition, features = FEATURES) {
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sample" });
}

async function fixture(): Promise<ModelState> {
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["site"] },
    parameters: {},
    run(ctx) {
      ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 1000, northSouth: 2000, elevation: 3000 } });
      ctx.edit({ type: "set_true_north", angleDeg: 31 });
      building.setSiteCrs(ctx, { ...SOURCE, gridScaleFactor: 0.9998, benchmarks: [
        { id: "CP-1", name: "Existing control", easting: units.m(120), northing: units.m(250), elevation: units.m(10), description: "Original benchmark" },
        { id: "E-ONLY", name: "Elevation only", elevation: units.m(-0.49) },
      ] });
      building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
    },
  });
  let model: ModelState | undefined;
  const check = checkScriptOutput(empty, await execute(empty, setup), { features: FEATURES, pictures: false, onAfterEdits(after) { model = after; } });
  if (!check.ok || !model) throw new Error("The control-point fixture didn't build.");
  return model;
}

async function review(model: ModelState, spec: SurveyControlSpec, features = FEATURES) {
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["site"] },
    parameters: {},
    run(ctx) { ctx.report("control", building.surveyControlReceipt(ctx, spec)); },
  });
  const output = await execute(model, script, features);
  if (output.kind !== "edits") throw new Error("Expected an edit report.");
  expect(output.report?.[0]?.value).toBeDefined();
  return { output, result: output.report?.[0]?.value as SurveyControlResult };
}

describe("reviewed coordinate-only survey control", () => {
  let model: ModelState;
  beforeAll(async () => { model = await fixture(); });

  it("reports selected coordinates and real residuals without altering the model", async () => {
    const snapshot = JSON.stringify(model);
    const { output, result } = await review(model, BASE);
    expect(output.batches).toEqual([]);
    if (result.status !== "preview") throw new Error(JSON.stringify(result));
    expect(result.sourceHash).toBe(`sha256:${sha256HexOf(CSV)}`);
    expect(result.selected).toEqual({ id: "CP-2", line: 4, easting: units.m(130.23), northing: units.m(260.31), elevation: units.m(9.82) });
    expect(result.comparisons).toMatchObject({ status: "compared", rowsRead: 3, checked: 1, missingSavedPoint: 1, incompleteSavedPoint: 1, rows: [{ id: "CP-1", line: 2 }] });
    expect(result.comparisons.maxHorizontal?.value).toBeCloseTo(0.005);
    expect(result.comparisons.maxVerticalMagnitude?.value).toBeCloseTo(0.02);
    expect(JSON.stringify(model)).toBe(snapshot);
  });

  it("reports not checked, not zero error, when no complete saved control matches", async () => {
    const { result } = await review(model, { ...BASE, csv: "id,easting,northing,elevation\nCP-2,1,2,3\nE-ONLY,5,6,7" });
    expect(result).toMatchObject({ status: "preview", comparisons: { status: "not_checked", checked: 0, missingSavedPoint: 1, incompleteSavedPoint: 1, rows: [] } });
    expect(result).not.toHaveProperty("comparisons.maxHorizontal");
    expect(result).not.toHaveProperty("comparisons.maxVerticalMagnitude");
  });

  it("deals in exact labeled length units and hashes the received text, not a normalized copy", async () => {
    const csv = "\uFEFFid,easting,northing,elevation\r\n\r\nCP-2,100,200,-.5\r\n";
    const { result } = await review(model, { ...BASE, csv, source: { ...SOURCE, linearUnit: "ftUS" } });
    if (result.status !== "preview") throw new Error(JSON.stringify(result));
    expect(result.selected.easting.value).toBeCloseTo(100 * 1200 / 3937, 6);
    expect(result.selected.easting.value).not.toBeCloseTo(100 * 0.3048, 6);
    expect(result.selected.elevation.value).toBeCloseTo(-0.5 * 1200 / 3937, 6);
    expect(result.selected.line).toBe(3);
    expect(result.sourceHash).toBe(`sha256:${sha256HexOf(csv)}`);
  });

  it("stages one site command and preserves prior benchmarks, site transform and other records", async () => {
    const { result: receipt } = await review(model, BASE);
    if (receipt.status !== "preview") throw new Error(JSON.stringify(receipt));
    const { output, result } = await review(model, { ...BASE, mode: "stage", expectedReceipt: receipt.receipt });
    expect(result.status).toBe("staged");
    expect(output.batches[0]?.commands).toEqual([expect.objectContaining({ type: "set_site_crs" })]);
    expect(output.batches).toHaveLength(1);
    let updated: ModelState | undefined;
    expect(checkScriptOutput(model, output, { features: FEATURES, pictures: false, onAfterEdits(after, changedIds) {
      expect(changedIds).toEqual(["site"]);
      updated = after;
    } }).ok).toBe(true);
    const prior = model.elements.site;
    const saved = updated?.elements.site;
    if (saved?.kind !== "site" || prior?.kind !== "site") throw new Error("Missing site.");
    expect(saved).toMatchObject({
      basePoint: prior.basePoint, basePointShared: prior.basePointShared, trueNorthDeg: prior.trueNorthDeg, surveyPoint: prior.surveyPoint,
      crs: { horizontalDatum: prior.crs?.horizontalDatum, verticalDatum: prior.crs?.verticalDatum, gridScaleFactor: 0.9998 },
    });
    expect(saved.crs?.benchmarks).toEqual([
      ...(prior.crs?.benchmarks ?? []),
      { id: "CP-2", name: "CP-2", eastingMm: 130230, northingMm: 260310, elevationMm: 9820, description: `Control handoff, ${receipt.sourceHash}, line 4.` },
    ]);
    expect(updated?.elements.L1).toEqual(model.elements.L1);
    const reloaded = JSON.parse(JSON.stringify(updated)) as ModelState;
    expect(reloaded.elements.site).toEqual(saved);
  });

  it.each([
    ["wrong CRS", { ...BASE, source: { ...SOURCE, crsCode: "LOCAL:2" } }, "exactly match"],
    ["unknown vertical datum", { ...BASE, source: { ...SOURCE, verticalDatum: "" } }, "exactly match"],
    ["wrong horizontal datum", { ...BASE, source: { ...SOURCE, horizontalDatum: "Another grid" } }, "exactly match"],
    ["missing point", { ...BASE, select: "missing" }, "Select one point"],
    ["existing id", { ...BASE, select: "CP-1" }, "already saved"],
    ["wrong header", { ...BASE, csv: "id,x,y,z\nCP-2,1,2,3" }, "Use the header"],
    ["bad number", { ...BASE, csv: "id,easting,northing,elevation\nCP-2,0,,3" }, "three decimal coordinates"],
    ["out-of-range", { ...BASE, csv: "id,easting,northing,elevation\nCP-2,200000000,2,3" }, "supported benchmark range"],
    ["duplicate rows", { ...BASE, csv: `${CSV}\nCP-2,1,2,3` }, "repeats"],
    ["too long", { ...BASE, csv: "a".repeat(16001) }, "too long"],
    ["too many rows", { ...BASE, csv: ["id,easting,northing,elevation", ...Array.from({ length: 129 }, (_, i) => `CP-${i},1,2,3`)].join("\n") }, "128 control points"],
  ] satisfies readonly (readonly [string, SurveyControlSpec, string])[])("refuses %s without staging", async (_name, spec, reason) => {
    const { output, result } = await review(model, spec);
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining(reason) });
  });

  it("does not stage if the selected point, the input text, or the site snapshot changed", async () => {
    const csv = `${CSV}\nCP-3,1,2,3`;
    const { result: initial } = await review(model, { ...BASE, csv });
    if (initial.status !== "preview") throw new Error(JSON.stringify(initial));
    const site = model.elements.site;
    if (site?.kind !== "site") throw new Error("Missing site.");
    const turned = { ...model, elements: { ...model.elements, site: { ...site, trueNorthDeg: site.trueNorthDeg + 1 } } };
    for (const [head, spec] of [
      [model, { ...BASE, csv, select: "CP-3" }],
      [model, { ...BASE, csv: csv.replaceAll("\n", "\r\n") }],
      [{ ...model, revision: 4 as Revision }, { ...BASE, csv }],
      [turned, { ...BASE, csv }],
    ] as const) {
      const { result, output } = await review(head, { ...spec, mode: "stage", expectedReceipt: initial.receipt });
      expect(output.batches).toEqual([]);
      expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("Review a new receipt") });
    }
  });

  it("preserves another session's benchmark when the already approved batch reaches a newer authority head", async () => {
    const { result: receipt } = await review(model, BASE);
    if (receipt.status !== "preview") throw new Error(JSON.stringify(receipt));
    const { output, result } = await review(model, { ...BASE, mode: "stage", expectedReceipt: receipt.receipt });
    const [approved] = output.batches;
    if (result.status !== "staged" || !approved) throw new Error("The control-point promotion did not stage.");
    const authority = await Sequencer.start(new InMemoryCommitStore(model));
    authority.setUpgradePolicy((feature) => FEATURES.includes(feature));
    const site = model.elements.site;
    if (site?.kind !== "site") throw new Error("Missing site.");
    const prior = site.crs?.benchmarks ?? [];
    const actor = { id: "survey-editor", name: "Survey Editor", kind: "human" } as const;
    const newer = await authority.submit({
      actor, clientSessionId: "other-tab", idempotencyKey: "save-other-benchmark", baseRevision: receipt.revision,
      command: { type: "set_site_crs", crs: { benchmarks: [...prior, { id: "CP-3", name: "Just surveyed", eastingMm: 25000, northingMm: 26000, elevationMm: 5000 }] } },
    });
    expect(newer).toMatchObject({ status: "committed", revision: receipt.revision + 1 });
    const intervening = await authority.head();
    const stale = await authority.submit({
      actor, clientSessionId: "reviewing-tab", idempotencyKey: "apply-reviewed-control", baseRevision: receipt.revision,
      command: approved,
    });
    expect(stale).toMatchObject({ status: "rejected", error: { code: "conflict", elementIds: ["site"] } });
    expect(await authority.head()).toEqual(intervening);
    expect(intervening.elements.site).toMatchObject({ crs: { benchmarks: [...prior, expect.objectContaining({ id: "CP-3" })] } });
  });

  it("requires saved local georeferencing and the native server storage gate", async () => {
    expect((await review(empty, BASE)).result).toMatchObject({ status: "refused", reason: expect.stringContaining("saved CRS") });
    expect((await review(model, BASE, FEATURES.filter((f) => f !== "site:crs"))).result).toMatchObject({ status: "refused", reason: expect.stringContaining("older version") });
  });
});

function attachmentFor(bytes: Buffer) {
  const file = { format: "mutiny-survey-csv/v1", byteCount: bytes.length, digest: `sha256:${sha256HexOf(bytes)}` } as const;
  return { attachment: { file, hex: bytes.toString("hex") }, expectedFile: file, select: "CP-2", source: SOURCE };
}
const ATTACHED = attachmentFor(Buffer.from("\uFEFF" + CSV.replaceAll("\n", "\r\n")));
async function fileReview(model: ModelState, spec: SurveyControlFileSpec, readback?: true) {
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["site"] },
    parameters: {},
    run(ctx) { ctx.report("attached control", readback ? building.verifySurveyBenchmarkFile(ctx, spec) : building.surveyControlFileReceipt(ctx, spec)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit output.");
  return { output, result: output.report?.[0]?.value as SurveyControlResult | SurveyBenchmarkFileReadback };
}

describe("retained survey CSV bytes", () => {
  let model: ModelState;
  beforeAll(async () => { model = await fixture(); });

  it("uses the exact BOM and CRLF bytes while keeping all source bytes out of its report", async () => {
    const { output, result } = await fileReview(model, ATTACHED);
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "preview", sourceHash: ATTACHED.expectedFile.digest, file: ATTACHED.expectedFile,
      selected: { id: "CP-2", line: 4, easting: units.m(130.23), elevation: units.m(9.82) } });
    expect(JSON.stringify(result)).not.toContain(ATTACHED.attachment.hex);
    const text = await review(model, { ...BASE, csv: "\uFEFF" + CSV.replaceAll("\n", "\r\n") });
    if (text.result.status !== "preview" || result.status !== "preview") throw new Error("Missing previews.");
    expect(text.result.sourceHash).toBe(result.sourceHash);
    expect(text.result.receipt).not.toBe(result.receipt);
  });

  it("rejects normalized line endings, tampered bytes, wrong digest, and invalid UTF-8 before staging", async () => {
    const unpinned = attachmentFor(Buffer.from(CSV)), malformed = attachmentFor(Buffer.from([0xc3, 0x28]));
    const wrongByte = { ...ATTACHED, attachment: { ...ATTACHED.attachment, hex: "00" + ATTACHED.attachment.hex.slice(2) } };
    const { result: first } = await fileReview(model, ATTACHED);
    if (first.status !== "preview") throw new Error("Missing preview.");
    for (const candidate of [{ ...ATTACHED, attachment: unpinned.attachment }, wrongByte, malformed]) {
      const read = await fileReview(model, candidate);
      expect(read.result).toMatchObject({ status: "refused", reason: expect.stringContaining("separately retained byte pin") });
      expect(read.output.batches).toEqual([]);
    }
    const newlyPinned = await fileReview(model, { ...unpinned, mode: "stage", expectedReceipt: first.receipt });
    expect(newlyPinned.result).toMatchObject({ status: "refused", reason: expect.stringContaining("Review a new receipt") });
    expect(newlyPinned.output.batches).toEqual([]);
  });

  it("saves only the chosen benchmark under approval and verifies bytes and the exact native row after reload", async () => {
    const { result: first } = await fileReview(model, ATTACHED);
    if (first.status !== "preview") throw new Error("Missing preview.");
    const { output, result } = await fileReview(model, { ...ATTACHED, mode: "stage", expectedReceipt: first.receipt });
    const [approved] = output.batches;
    expect(result.status).toBe("staged");
    expect(output.batches).toHaveLength(1);
    if (!approved) throw new Error("Expected one native batch.");
    const authority = await Sequencer.start(new InMemoryCommitStore(model));
    authority.setUpgradePolicy((feature) => FEATURES.includes(feature));
    const applied = await authority.submit({ actor: { id: "survey-reviewer", kind: "human", name: "Survey Reviewer" },
      clientSessionId: "survey-proof", idempotencyKey: "accept-attachment", baseRevision: first.revision, command: approved });
    expect(applied).toMatchObject({ status: "committed", revision: first.revision + 1 });
    const reloaded = JSON.parse(JSON.stringify(await authority.head())) as ModelState;
    const { result: checked, output: read } = await fileReview(reloaded, ATTACHED, true);
    expect(read.batches).toEqual([]);
    expect(checked).toEqual({ status: "verified", file: ATTACHED.expectedFile, revision: first.revision + 1, benchmarkId: "CP-2", line: 4 });
    expect(reloaded.elements.L1).toEqual(model.elements.L1);
    expect(JSON.stringify(reloaded)).not.toContain(ATTACHED.attachment.hex);
    const site = reloaded.elements.site;
    if (site?.kind !== "site" || !site.crs) throw new Error("Missing exact saved CRS.");
    const changed = { ...site, crs: { ...site.crs, benchmarks: site.crs.benchmarks?.map((row) =>
      row.id === "CP-2" ? { ...row, elevationMm: row.elevationMm + 1 } : row) } };
    const wrong = { ...reloaded, elements: { ...reloaded.elements, site: changed } };
    expect((await fileReview(wrong, ATTACHED, true)).result.status).toBe("refused");
    const mismatchedData: SurveyControlAttachmentSpec = { ...ATTACHED, source: { ...SOURCE, linearUnit: "ft" } };
    expect((await fileReview(reloaded, mismatchedData, true)).result.status).toBe("refused");
  });
});
