/**
 * @jest-environment node
 *
 * End-to-end saved-project replay for the #5074 / #5078 fire pump & wet-system study:
 *  - Baseline save in a disposable test project via real MCP preview + approval (`--approve ask`)
 *  - Immutable issued sheet capture (`issueDrawingSet`, write-once PDF + manifest + block snapshot)
 *  - Approved demand edit (750 → 900 gpm, fixed 750 gpm / 100 psi rating & 55/40 @ 1,000 gpm supply)
 *    reopened from a fresh MCP client: only the demand result moves; rated discharge stays 146.2 psi
 *  - Separate supply-curve edits (pump 50/32 @ 1,000 gpm; wet system 35/18 @ 50 → 35/18 @ 15 → 45/28 @ 60)
 *    checked against hand calculations for both modeled (`Q^1.852`) and explicit (`Q^1.85`) methods
 *  - Earlier issued sheet copy stays byte-identical and distinguishable by revision & hash
 *  - Control cases: missing supply curve (`Unavailable`) and incompatible curve anchors (`80/100/85` FAIL)
 *  - User without write permission (`readOnly: true`) cannot save; persisted revision is unchanged
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { PDFDocument } from "pdf-lib";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { canonicalJson, type DrawingItem, type ModelState } from "@permitzip/bim-kernel";
import { fieldBlockTextBlock } from "@permitzip/bim-kernel/blocks";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  blockSnapshotsAt,
  blockStatuses,
  frozenBlocksFrom,
  issueDrawingSet,
  nodeNoteFonts,
  sheetBlockValues,
} from "@permitzip/bim-sheets";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import {
  LOCAL_RUNS_WHERE,
  READ_ONLY_REFUSAL,
  createLocalHost,
  startInMemoryModelServer,
  starterModel,
  type LocalModelServer,
} from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");

type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function renderedFieldText(model: ModelState, blockId: string, frozen?: ReturnType<typeof frozenBlocksFrom>): string {
  const item = model.elements[blockId] as DrawingItem | undefined;
  if (!item || item.kind !== "drawing_item") throw new Error(`Missing drawing_item ${blockId}`);
  const block = fieldBlockTextBlock(model, item, frozen ? { frozen } : {});
  return (block?.layout.lines ?? []).map((line) => line.pieces.map((p) => p.text).join("")).join("\n");
}

const BASELINE_PUMP_SCRIPT = `
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] },
  parameters: {},
  run(ctx) {
    const spec = {
      mark: "FP-5078",
      demand_flow_gpm: 750,
      demand_pressure_psi: 110,
      flow_test: { static_psi: 55, residual_psi: 40, test_flow_gpm: 1000 },
      rated_flow_gpm: 750 as const,
      rated_pressure_psi: 100,
      churn_pressure_psi: 120,
      overload_pressure_psi: 65,
      component_rating_psi: 300,
      pump_efficiency_rated: 0.75,
      pump_efficiency_overload: 0.75,
      service_factor: 1,
      driver_type: "electric" as const,
      voltage_v: 480,
    };
    const res = plumbing.firePumpNfpa20(ctx, spec);
    const sheet = documents.sheet(ctx, {
      id: "sheet-fp-5078",
      number: "FP-5078",
      name: "FIRE PUMP REOPEN STUDY",
      discipline: "plumbing",
    });
    documents.setSheet(ctx, sheet, {
      revisions: [{ number: "0", description: "BASELINE 750 GPM STUDY", date: "2027-01-02" }],
    });
    const block = plumbing.firePumpNfpa20Block(spec);
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(30) },
      { id: "blk-fp-5078", graphics: { maxWidthMm: 340 }, options: block.options },
    );
    ctx.label("Baseline 750 gpm fire pump study");
    ctx.note({ publicNote: "Saved baseline 750 gpm fire pump study on sheet FP-5078." });
    ctx.report("baseline", {
      blockId,
      status: res.status,
      demandFlowGpm: res.detail.demandFlowGpm,
      ratedFlowGpm: res.detail.ratedFlowGpm,
      ratedPressurePsi: res.detail.ratedPressurePsi,
      suctionResidualPsi: res.detail.suctionResidualPsi,
      pumpBoostAtDemandPsi: res.detail.pumpBoostAtDemandPsi,
      pumpBoostAtRatedPsi: res.detail.pumpBoostAtRatedPsi,
      dischargePressureAtDemandPsi: res.detail.dischargePressureAtDemandPsi,
      dischargePressureAtRatedPsi: res.detail.dischargePressureAtRatedPsi,
      dischargePressureAtOverloadPsi: res.detail.dischargePressureAtOverloadPsi,
      maxSystemPressurePsi: res.detail.maxSystemPressurePsi,
      selectedDriverHp: res.detail.selectedDriverHp,
      operatingPct: res.detail.operatingPct,
    });
  },
});
`;

function updatePumpScript(opts: {
  readonly label: string;
  readonly revNumber: string;
  readonly revDescription: string;
  readonly options: Readonly<Record<string, number>>;
}): string {
  return `
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {},
  run(ctx) {
    documents.updateCalcBlock(ctx, "blk-fp-5078", {
      options: ${JSON.stringify(opts.options)},
    });
    documents.setSheet(ctx, "sheet-fp-5078", {
      revisionPatch: {
        upsert: [{ number: ${JSON.stringify(opts.revNumber)}, description: ${JSON.stringify(opts.revDescription)}, date: "2027-01-02" }],
      },
    });
    ctx.label(${JSON.stringify(opts.label)});
    ctx.note({ publicNote: ${JSON.stringify(opts.label)} });
  },
});
`;
}

const READ_SAVED_PUMP_SCRIPT = `
import { defineScript, documents, plumbing } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] },
  parameters: {},
  run(ctx) {
    const block = ctx.model.find("blk-fp-5078");
    if (!block || block.kind !== "drawing_item" || block.shape !== "field_block" || !block.block?.calc?.options) {
      throw new Error("Missing saved fire pump calculation block blk-fp-5078");
    }
    const o = block.block.calc.options;
    const spec = {
      mark: String(o.mark ?? "FP-5078"),
      demand_flow_gpm: Number(o.demand_flow_gpm),
      demand_pressure_psi: Number(o.demand_pressure_psi),
      flow_test: {
        static_psi: Number(o.flow_test_static_psi),
        residual_psi: Number(o.flow_test_residual_psi),
        test_flow_gpm: Number(o.flow_test_gpm),
      },
      rated_flow_gpm: Number(o.rated_flow_gpm) as 750,
      rated_pressure_psi: Number(o.rated_pressure_psi),
      churn_pressure_psi: Number(o.churn_pressure_psi),
      overload_pressure_psi: Number(o.overload_pressure_psi),
      component_rating_psi: Number(o.component_rating_psi),
      pump_efficiency_rated: Number(o.pump_efficiency_rated),
      pump_efficiency_overload: Number(o.pump_efficiency_overload),
      service_factor: Number(o.service_factor),
      driver_type: (o.driver_type === "diesel" ? "diesel" : "electric") as "electric" | "diesel",
      voltage_v: Number(o.voltage_v),
    };
    const res = plumbing.firePumpNfpa20(ctx, spec);
    const sheetEl = ctx.model.find("sheet-fp-5078");
    const sheetRevisions = sheetEl && sheetEl.kind === "sheet" ? (sheetEl.props?.revisions ?? []) : [];
    const sheet = documents.inspectSheet(ctx, "sheet-fp-5078");
    ctx.report("reopened", {
      revision: ctx.model.revision,
      sheetNumber: sheet.number,
      sheetRevisions,
      storedOptions: o,
      status: res.status,
      demandFlowGpm: res.detail.demandFlowGpm,
      ratedFlowGpm: res.detail.ratedFlowGpm,
      ratedPressurePsi: res.detail.ratedPressurePsi,
      suctionStaticPsi: res.detail.suctionStaticPsi,
      suctionResidualPsi: res.detail.suctionResidualPsi,
      pumpBoostAtDemandPsi: res.detail.pumpBoostAtDemandPsi,
      pumpBoostAtRatedPsi: res.detail.pumpBoostAtRatedPsi,
      pumpBoostAtOverloadPsi: res.detail.pumpBoostAtOverloadPsi,
      dischargePressureAtDemandPsi: res.detail.dischargePressureAtDemandPsi,
      dischargePressureAtRatedPsi: res.detail.dischargePressureAtRatedPsi,
      dischargePressureAtOverloadPsi: res.detail.dischargePressureAtOverloadPsi,
      maxSystemPressurePsi: res.detail.maxSystemPressurePsi,
      selectedDriverHp: res.detail.selectedDriverHp,
      operatingPct: res.detail.operatingPct,
      curveAnchorsOk: res.detail.curveAnchorsOk,
    });
  },
});
`;

const BASELINE_WET_SCRIPT = `
import { building, defineScript, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true, calc: ["plumbing.fire_hydraulics"] },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const system = { id: "ex-fp5078", name: "Synthetic FP-5078 wet tree", kind: "fire_protection_wet" } as const;
    const x = 311000, y = 289000, id = "S5078-A", segment = "s5078-main-s1";
    ctx.edit({
      type: "route_run", levelId, domain: "pipe", system, elevationMm: 2500,
      size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
      idPrefix: "s5078-main", points: [{ x, y }, { x: x + 5000, y }],
    });
    ctx.edit({ type: "set_system_design", systemId: system.id, design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams" } } });
    const head = parts.part("FP-5078 sprinkler", { category: "pipe_accessory", type: id });
    head.cylinder({ diameter: units.mm(40), height: units.mm(50) });
    head.connectorAt({
      id: "inlet", label: "Inlet", domain: "pipe", systemKind: system.kind, shape: "round",
      diameter: units.in(1), at: [units.mm(0), units.mm(0), units.mm(50)], facing: [-1, 0, 0],
      flowDirection: "in", role: "load",
    });
    const partType = parts.fpDeviceType(
      head.build(), "sprinkler",
      units.of("k_factor", 5.6, "gpm/psi^0.5"), units.of("pressure", 10, "psi"),
    );
    ctx.edit({
      type: "place_part", partId: id, typeId: id + "-type", mark: id, partType, levelId,
      position: { x: x + 5000, y }, offsetMm: 2450, discipline: "fire_protection",
    });
    ctx.edit({ type: "connect_runs", a: { elementId: segment, port: "end" }, b: { elementId: id, port: "inlet" } });
    const markerId = plumbing.markWetSupply(ctx, {
      systemId: system.id, staticPsi: 35, residualPsi: 18, residualGpm: 50, source: "Synthetic S1",
    });
    ctx.label("Baseline synthetic wet-system supply study");
    ctx.note({ publicNote: "Saved synthetic wet-system baseline ex-fp5078." });
    ctx.report("wet-baseline", { markerId });
  },
});
`;

function updateWetSupplyScript(staticPsi: number, residualPsi: number, residualGpm: number, source: string): string {
  return `
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.edit({
      type: "set_parameters",
      id: "fp-supply-ex-fp5078",
      scope: "instance",
      values: {
        fp_static_psi: ${staticPsi},
        fp_residual_psi: ${residualPsi},
        fp_residual_gpm: ${residualGpm},
        fp_supply_source: ${JSON.stringify(source)},
      },
    });
    ctx.label(${JSON.stringify(`Update wet supply to ${staticPsi}/${residualPsi} @ ${residualGpm} gpm`)});
    ctx.note({ publicNote: ${JSON.stringify(`Updated wet supply marker to ${source}.`)} });
  },
});
`;
}

const READ_WET_STUDY_SCRIPT = `
import { defineScript, plumbing } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true, calc: ["plumbing.fire_hydraulics"] },
  parameters: {},
  run(ctx) {
    const modeled = plumbing.wetTree(ctx, "ex-fp5078");
    const curve = modeled.audit.supplyCurve;
    const pipe = modeled.audit.products.find((p) => p.runId === "s5078-main-s1");
    if (!curve || !pipe) throw new Error("Missing supply curve or entry pipe");
    const explicit = plumbing.fireHydraulics(ctx, {
      design_density_gpm_sqft: 0.1,
      c_factor: 120,
      min_operating_psi: 10,
      branch_heads: [{
        id: "S5078-A",
        k_factor: 5.6,
        coverage_area_sqft: 100,
        length_to_next_ft: 5000 / 304.8,
        internal_diameter_in: pipe.listedBoreMm / 25.4,
      }],
      water_supply: {
        static_psi: curve.staticPsi,
        residual_psi: curve.residualPsi,
        test_flow_gpm: curve.residualGpm,
        source: curve.source,
      },
    });
    ctx.report("wet-reopened", {
      revision: ctx.model.revision,
      boreIn: pipe.listedBoreMm / 25.4,
      curve,
      explicit: { status: explicit.status, supply: explicit.supply },
    });
  },
});
`;

const CONTROL_CASES_SCRIPT = `
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] },
  parameters: {},
  run(ctx) {
    const missingSupplyCurveSpec = {
      mark: "FP-NO-CURVE",
      demand_flow_gpm: 900,
      demand_pressure_psi: 110,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      rated_flow_gpm: 750 as const,
      rated_pressure_psi: 100,
      churn_pressure_psi: 120,
      overload_pressure_psi: 65,
      component_rating_psi: 300,
      pump_efficiency_rated: 0.75,
      pump_efficiency_overload: 0.75,
      service_factor: 1,
    };
    const incompatibleCurveSpec = {
      mark: "FP-BAD-CURVE",
      demand_flow_gpm: 750,
      demand_pressure_psi: 110,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      rated_flow_gpm: 750 as const,
      rated_pressure_psi: 100,
      churn_pressure_psi: 80,
      overload_pressure_psi: 85,
      component_rating_psi: 300,
      pump_efficiency_rated: 0.75,
      pump_efficiency_overload: 0.75,
      service_factor: 1,
    };
    const missingRes = plumbing.firePumpNfpa20(ctx, missingSupplyCurveSpec);
    const badRes = plumbing.firePumpNfpa20(ctx, incompatibleCurveSpec);
    const sheet = documents.sheet(ctx, {
      id: "sheet-fp-controls",
      number: "FP-5078C",
      name: "FIRE PUMP CONTROLS",
      discipline: "plumbing",
    });
    const bMissing = plumbing.firePumpNfpa20Block(missingSupplyCurveSpec);
    const bBad = plumbing.firePumpNfpa20Block(incompatibleCurveSpec);
    documents.placeCalcBlock(ctx, sheet, bMissing.template, { x: units.mm(25), y: units.mm(30) }, {
      id: "blk-fp-missing", graphics: { maxWidthMm: 340 }, options: bMissing.options,
    });
    documents.placeCalcBlock(ctx, sheet, bBad.template, { x: units.mm(395), y: units.mm(30) }, {
      id: "blk-fp-bad", graphics: { maxWidthMm: 340 }, options: bBad.options,
    });
    ctx.label("Save missing-curve and incompatible-curve controls");
    ctx.report("controls", {
      missing: {
        status: missingRes.status,
        dischargePressureAtRatedPsi: missingRes.detail.dischargePressureAtRatedPsi,
        dischargePressureAtOverloadPsi: missingRes.detail.dischargePressureAtOverloadPsi,
      },
      incompatible: {
        status: badRes.status,
        curveAnchorsOk: badRes.detail.curveAnchorsOk,
        failedChecks: badRes.detail.failedChecks,
        churnPressurePsi: badRes.detail.churnPressurePsi,
        ratedPressurePsi: badRes.detail.ratedPressurePsi,
        overloadPressurePsi: badRes.detail.overloadPressurePsi,
      },
    });
  },
});
`;

describe("fire pump & wet-system saved-project reopen study (#5078 / #5074)", () => {
  let models: LocalModelServer;
  let outDir: string;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-5078-"));
  });

  afterAll(async () => {
    await models.close();
    await rm(outDir, { recursive: true, force: true });
  });

  async function openClient(opts: {
    readonly person?: string;
    readonly readOnly?: boolean;
    readonly answer?: () => "approve" | "decline";
    readonly asked?: string[];
  } = {}): Promise<{ client: Client; call: (name: string, args: Body) => Promise<Body>; close: () => Promise<void> }> {
    const host = createLocalHost({
      server: models,
      repoRoot: REPO_ROOT,
      person: opts.person ?? "engineer-a",
      approve: "ask",
      ...(opts.readOnly ? { readOnly: true } : {}),
    });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client(
      { name: `client-${opts.person ?? "engineer"}`, version: "1.0.0" },
      { capabilities: { elicitation: {} } },
    );
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      opts.asked?.push(request.params.message);
      const decision = opts.answer?.() ?? "approve";
      return decision === "approve" ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return {
      client,
      call: async (name, args) => bodyOf(await client.callTool({ name, arguments: args })),
      close: async () => {
        await client.close();
        host.dispose();
      },
    };
  }

  async function previewAndApprove(
    call: (name: string, args: Body) => Promise<Body>,
    modelId: string,
    source: string,
    reads: Record<string, unknown>,
  ): Promise<{ readonly preview: Body; readonly applied: Body }> {
    const preview = await call("bim_run_script", { model_id: modelId, script: { source, reads } });
    expect(preview).toMatchObject({ status: "previewed", approval_asks: "every_time" });
    const args = (preview.apply_with as { args: Body }).args;
    const applied = await call("bim_apply_output", args);
    expect(applied).toMatchObject({ status: "saved" });
    return { preview, applied };
  }

  async function issueSheetToDisk(model: ModelState, sheetId: string, issueId: string, name: string) {
    const snapshotText = canonicalJson(model);
    const issued = await issueDrawingSet(snapshotText, {
      issueId,
      name,
      issuedBy: "Synthetic Study Runner",
      capturedAt: "2027-01-02T12:00:00.000Z",
      sheets: [sheetId],
      projectName: "Disposable Fire Pump Study",
      projectNumber: "FP-5078",
      title: name,
      noteFonts: nodeNoteFonts(),
      renderer: "mutinybim-5078-test",
    });
    const pdfPath = path.join(outDir, issued.pdf.name);
    const manifestPath = path.join(outDir, `${issueId}.manifest.json`);
    await writeFile(pdfPath, issued.pdf.bytes, { flag: "wx" });
    await writeFile(manifestPath, JSON.stringify(issued.manifest, null, 2), { flag: "wx" });
    const pdfDoc = await PDFDocument.load(issued.pdf.bytes);
    return { issued, pdfPath, manifestPath, subject: pdfDoc.getSubject(), keywords: pdfDoc.getKeywords() };
  }

  it("reopens an approved demand edit, a separate supply edit, keeps earlier issued copies intact, and refuses read-only writes", async () => {
    const modelId = "fp-study-5078-pump";
    await models.seed(starterModel(modelId));

    // --- 1. Save baseline (750 gpm / 110 psi, fixed 750 gpm / 100 psi rating, 55/40 @ 1,000 gpm supply) ---
    const askedBaseline: string[] = [];
    const c1 = await openClient({ person: "engineer-baseline", answer: () => "approve", asked: askedBaseline });
    let baselineRev: number;
    try {
      const { applied } = await previewAndApprove(c1.call, modelId, BASELINE_PUMP_SCRIPT, {
        levels: true, kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"],
      });
      baselineRev = Number(applied.revision);
      expect(baselineRev).toBeGreaterThan(0);
      expect(askedBaseline).toHaveLength(1);
    } finally {
      await c1.close();
    }

    const baselineModel = await models.head(modelId);
    expect(baselineModel).toBeDefined();
    if (!baselineModel) return;
    expect(baselineModel.revision).toBe(baselineRev);
    const baselineBlockSnaps = blockSnapshotsAt(baselineModel, ["sheet-fp-5078"]);
    expect(baselineBlockSnaps).toHaveLength(1);
    const baselineSnap = baselineBlockSnaps[0];
    expect(baselineSnap).toBeDefined();
    if (!baselineSnap) return;
    expect(baselineSnap.modelRevision).toBe(baselineRev);
    expect(baselineSnap.rendered.text).toContain("146.2 psi");

    const baselineIssue = await issueSheetToDisk(baselineModel, "sheet-fp-5078", "issue-rev1-baseline", "FP-5078 Baseline 750 gpm");
    expect(baselineIssue.issued.manifest.modelRevision).toBe(baselineRev);
    expect(baselineIssue.subject).toBe(`Model revision ${baselineRev}`);
    expect(baselineIssue.keywords).toContain(`model-revision:${baselineRev}`);
    expect(baselineIssue.keywords).toContain(`snapshot-sha256:${baselineIssue.issued.snapshot.sha256}`);

    // --- 2. Preview + decline leaves revision unchanged; preview + approve demand edit (750 → 900 gpm) ---
    const demandEditSource = updatePumpScript({
      label: "Update design demand to 900 gpm",
      revNumber: "1",
      revDescription: "DEMAND 900 GPM (RATING & SUPPLY FIXED)",
      options: { demand_flow_gpm: 900 },
    });

    const cDecline = await openClient({ person: "engineer-reviewer", answer: () => "decline" });
    try {
      const preview = await cDecline.call("bim_run_script", {
        model_id: modelId,
        script: { source: demandEditSource, reads: { kinds: ["sheet", "drawing_item"] } },
      });
      expect(preview).toMatchObject({ status: "previewed", approval_asks: "every_time" });
      expect((await models.head(modelId))?.revision).toBe(baselineRev);
      const declined = await cDecline.call("bim_apply_output", (preview.apply_with as { args: Body }).args);
      expect(declined).toMatchObject({ status: "not_approved", nothing_changed: true });
      expect((await models.head(modelId))?.revision).toBe(baselineRev);
    } finally {
      await cDecline.close();
    }

    const cEdit = await openClient({ person: "engineer-reviewer", answer: () => "approve" });
    let demandRev: number;
    try {
      const { applied } = await previewAndApprove(cEdit.call, modelId, demandEditSource, {
        kinds: ["sheet", "drawing_item"],
      });
      demandRev = Number(applied.revision);
      expect(demandRev).toBe(baselineRev + 1);
    } finally {
      await cEdit.close();
    }

    // --- 3. Reopen from a fresh MCP client & compare calculator, script, sheet, and saved revision ---
    const cFresh1 = await openClient({ person: "fresh-verifier-1" });
    let reopenedDemand: Record<string, unknown>;
    try {
      const readRun = await cFresh1.call("bim_run_script", {
        model_id: modelId,
        script: { source: READ_SAVED_PUMP_SCRIPT, reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] } },
      });
      expect(readRun).toMatchObject({ status: "reported" });
      const report = (readRun.report as Array<{ label: string; value: Record<string, unknown> }>).find((r) => r.label === "reopened");
      expect(report).toBeDefined();
      if (!report) return;
      reopenedDemand = report.value;
    } finally {
      await cFresh1.close();
    }

    const expectedSuctionAt750 = 55 - 15 * (750 / 1000) ** 1.85;
    const expectedSuctionAt900 = 55 - 15 * (900 / 1000) ** 1.85;
    const expectedSuctionAt1125 = 55 - 15 * (1125 / 1000) ** 1.85;
    expect(reopenedDemand).toMatchObject({
      revision: demandRev,
      sheetNumber: "FP-5078",
      status: "PASS",
      demandFlowGpm: 900,
      ratedFlowGpm: 750,
      ratedPressurePsi: 100,
      suctionStaticPsi: 55,
      operatingPct: 120,
      pumpBoostAtDemandPsi: expect.closeTo(88, 8),
      pumpBoostAtRatedPsi: expect.closeTo(100, 8),
      pumpBoostAtOverloadPsi: expect.closeTo(65, 8),
      maxSystemPressurePsi: 175,
      selectedDriverHp: 60,
      curveAnchorsOk: true,
    });
    expect(Number(reopenedDemand.suctionResidualPsi)).toBeCloseTo(expectedSuctionAt900, 6);
    expect(Number(reopenedDemand.dischargePressureAtDemandPsi)).toBeCloseTo(88 + expectedSuctionAt900, 6);
    // Rated discharge and overload discharge STAY FIXED when rating and supply stay fixed!
    expect(Number(reopenedDemand.dischargePressureAtRatedPsi)).toBeCloseTo(100 + expectedSuctionAt750, 6);
    expect(Number(reopenedDemand.dischargePressureAtOverloadPsi)).toBeCloseTo(65 + expectedSuctionAt1125, 6);

    // Check reopened sheet calc spec directly against script & calculator
    const demandModel = await models.head(modelId);
    expect(demandModel).toBeDefined();
    if (!demandModel) return;
    const demandBlockItem = demandModel.elements["blk-fp-5078"] as DrawingItem;
    const placedDemand = placeCalcSheet(
      demandModel,
      "plumbing.fire_pump_nfpa20",
      { options: demandBlockItem.block?.calc?.options },
      { tables: { table: () => null }, limits: { project: [], firm: [] } },
    );
    expect("refused" in placedDemand).toBe(false);
    if ("refused" in placedDemand) return;
    const demandCurveRows = placedDemand.spec.sections?.[0]?.rows ?? [];
    expect(demandCurveRows.find((r) => r[0] === "Design demand")).toEqual([
      "Design demand", "900 gpm", "88.0 psi", "130.7 psi", "120.0% (<= 150%)", "PASS",
    ]);
    expect(demandCurveRows.find((r) => r[0] === "100% Rated")).toEqual([
      "100% Rated", "750 gpm", "100.0 psi", "146.2 psi", "100.0% rated", "REF",
    ]);
    expect(demandCurveRows.find((r) => r[0] === "150% Overload")).toEqual([
      "150% Overload", "1,125 gpm", "65.0 psi", "101.3 psi", "65.0% (>= 65%)", "PASS",
    ]);

    // Issue Rev 2 copy & prove earlier Rev 1 copy stays byte-identical and distinguishable
    const demandIssue = await issueSheetToDisk(demandModel, "sheet-fp-5078", "issue-rev2-demand900", "FP-5078 Demand 900 gpm");
    expect(demandIssue.issued.manifest.modelRevision).toBe(demandRev);
    expect(demandIssue.subject).toBe(`Model revision ${demandRev}`);
    expect(demandIssue.keywords).toContain(`model-revision:${demandRev}`);
    expect(demandIssue.issued.snapshot.sha256).not.toBe(baselineIssue.issued.snapshot.sha256);
    expect(demandIssue.issued.pdf.sha256).not.toBe(baselineIssue.issued.pdf.sha256);
    expect(demandIssue.issued.pdf.name).not.toBe(baselineIssue.issued.pdf.name);
    // Earlier PDF on disk is completely intact and byte-identical
    const rereadBaselineBytes = await readFile(baselineIssue.pdfPath);
    expect(sha256Hex(rereadBaselineBytes)).toBe(baselineIssue.issued.pdf.sha256);
    const rereadBaselineManifest = JSON.parse(await readFile(baselineIssue.manifestPath, "utf8")) as { modelRevision: number; pdfSha256: string };
    expect(rereadBaselineManifest.modelRevision).toBe(baselineRev);
    expect(rereadBaselineManifest.pdfSha256).toBe(baselineIssue.issued.pdf.sha256);
    // Block freshness distinguishes live Rev 2 from frozen Rev 1 while earlier frozen snapshot keeps 750 gpm / 146.2 psi
    const latestIssued = new Map([[baselineSnap.blockId, { valueHash: baselineSnap.valueHash, issueLabel: `Rev ${baselineRev}`, rendered: baselineSnap.rendered }]]);
    const [statusAtDemand] = blockStatuses(sheetBlockValues(demandModel, ["sheet-fp-5078"]), latestIssued);
    expect(statusAtDemand?.freshness).toEqual({ state: "changed_since", issueLabel: `Rev ${baselineRev}` });
    expect(renderedFieldText(demandModel, "blk-fp-5078")).toContain("130.7 psi");
    expect(renderedFieldText(demandModel, "blk-fp-5078", frozenBlocksFrom(baselineBlockSnaps))).toContain("750 gpm");
    expect(renderedFieldText(demandModel, "blk-fp-5078", frozenBlocksFrom(baselineBlockSnaps))).not.toContain("130.7 psi");

    // --- 4. Separate run: change supply curve (55/40 → 50/32 @ 1,000 gpm) & check BOTH affected values against hand calc ---
    const supplyEditSource = updatePumpScript({
      label: "Update supply curve to 50/32 @ 1,000 gpm",
      revNumber: "2",
      revDescription: "SUPPLY CURVE 50/32 @ 1000 GPM",
      options: { flow_test_static_psi: 50, flow_test_residual_psi: 32, flow_test_gpm: 1000 },
    });
    const cSupply = await openClient({ person: "engineer-supply", answer: () => "approve" });
    let supplyRev: number;
    try {
      const { applied } = await previewAndApprove(cSupply.call, modelId, supplyEditSource, {
        kinds: ["sheet", "drawing_item"],
      });
      supplyRev = Number(applied.revision);
      expect(supplyRev).toBe(demandRev + 1);
    } finally {
      await cSupply.close();
    }

    const cFresh2 = await openClient({ person: "fresh-verifier-2" });
    let reopenedSupply: Record<string, unknown>;
    try {
      const readRun = await cFresh2.call("bim_run_script", {
        model_id: modelId,
        script: { source: READ_SAVED_PUMP_SCRIPT, reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] } },
      });
      expect(readRun).toMatchObject({ status: "reported" });
      const supplyReport = (readRun.report as Array<{ label: string; value: Record<string, unknown> }>).find((r) => r.label === "reopened");
      expect(supplyReport).toBeDefined();
      if (!supplyReport) return;
      reopenedSupply = supplyReport.value;
    } finally {
      await cFresh2.close();
    }

    const handSuction750 = 50 - 18 * (750 / 1000) ** 1.85;
    const handSuction900 = 50 - 18 * (900 / 1000) ** 1.85;
    const handSuction1125 = 50 - 18 * (1125 / 1000) ** 1.85;
    expect(reopenedSupply.revision).toBe(supplyRev);
    expect(Number(reopenedSupply.dischargePressureAtRatedPsi)).toBeCloseTo(100 + handSuction750, 6);
    expect(Number(reopenedSupply.dischargePressureAtDemandPsi)).toBeCloseTo(88 + handSuction900, 6);
    expect(Number(reopenedSupply.dischargePressureAtOverloadPsi)).toBeCloseTo(65 + handSuction1125, 6);
    expect(Number(reopenedSupply.maxSystemPressurePsi)).toBeCloseTo(170, 6);

    const supplyModel = await models.head(modelId);
    expect(supplyModel).toBeDefined();
    if (!supplyModel) return;
    const supplyBlockItem = supplyModel.elements["blk-fp-5078"] as DrawingItem;
    const placedSupply = placeCalcSheet(
      supplyModel,
      "plumbing.fire_pump_nfpa20",
      { options: supplyBlockItem.block?.calc?.options },
      { tables: { table: () => null }, limits: { project: [], firm: [] } },
    );
    expect("refused" in placedSupply).toBe(false);
    if ("refused" in placedSupply) return;
    const supplyCurveRows = placedSupply.spec.sections?.[0]?.rows ?? [];
    expect(supplyCurveRows.find((r) => r[0] === "Design demand")?.[3]).toBe("123.2 psi");
    expect(supplyCurveRows.find((r) => r[0] === "100% Rated")?.[3]).toBe("139.4 psi");
    expect(supplyCurveRows.find((r) => r[0] === "150% Overload")?.[3]).toBe("92.6 psi");

    // --- 5. User without write permission cannot save; revision remains strictly unchanged ---
    const cReadOnly = await openClient({ person: "viewer-no-write", readOnly: true, answer: () => "approve" });
    try {
      // Read-only actor can still read the saved study
      const roRead = await cReadOnly.call("bim_run_script", {
        model_id: modelId,
        script: { source: READ_SAVED_PUMP_SCRIPT, reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] } },
      });
      expect(roRead).toMatchObject({ status: "reported" });
      // Attempting to apply an edit is refused and leaves revision unchanged
      const attempted = updatePumpScript({
        label: "Unauthorized demand edit to 1000 gpm",
        revNumber: "3",
        revDescription: "SHOULD NOT LAND",
        options: { demand_flow_gpm: 1000 },
      });
      const preview = await cReadOnly.call("bim_run_script", {
        model_id: modelId,
        script: { source: attempted, reads: { kinds: ["sheet", "drawing_item"] } },
      });
      expect(preview).toMatchObject({ status: "previewed" });
      const refused = await cReadOnly.call("bim_apply_output", (preview.apply_with as { args: Body }).args);
      expect(refused).toMatchObject({ status: "refused", code: "read_only", message: READ_ONLY_REFUSAL });
    } finally {
      await cReadOnly.close();
    }

    expect((await models.head(modelId))?.revision).toBe(supplyRev);
    const cFreshAfterRefusal = await openClient({ person: "fresh-verifier-3" });
    try {
      const verify = await cFreshAfterRefusal.call("bim_run_script", {
        model_id: modelId,
        script: { source: READ_SAVED_PUMP_SCRIPT, reads: { kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"] } },
      });
      const repEntry = (verify.report as Array<{ label: string; value: Record<string, unknown> }>).find((r) => r.label === "reopened");
      expect(repEntry).toBeDefined();
      if (!repEntry) return;
      const rep = repEntry.value;
      expect(rep.revision).toBe(supplyRev);
      expect(rep.demandFlowGpm).toBe(900);
    } finally {
      await cFreshAfterRefusal.close();
    }
  }, 180_000);

  it("reopens wet-system supply changes and verifies modeled (Q^1.852) vs explicit (Q^1.85) bounds plus missing/incompatible pump controls", async () => {
    const wetModelId = "fp-study-5078-wet";
    await models.seed(starterModel(wetModelId));

    // 1. Save wet-system baseline (35/18 @ 50 gpm) + control sheet (missing curve & incompatible 80/100/85 curve)
    const c1 = await openClient({ person: "engineer-wet", answer: () => "approve" });
    try {
      await previewAndApprove(c1.call, wetModelId, BASELINE_WET_SCRIPT, { all: true, calc: ["plumbing.fire_hydraulics"] });
      await previewAndApprove(c1.call, wetModelId, CONTROL_CASES_SCRIPT, {
        levels: true, kinds: ["sheet", "drawing_item"], calc: ["plumbing.fire_pump_nfpa20"],
      });
    } finally {
      await c1.close();
    }

    // Verify reopened control blocks on persisted model
    const afterControls = await models.head(wetModelId);
    expect(afterControls).toBeDefined();
    if (!afterControls) return;
    const missingItem = afterControls.elements["blk-fp-missing"] as DrawingItem;
    const missingSheet = placeCalcSheet(
      afterControls, "plumbing.fire_pump_nfpa20", { options: missingItem.block?.calc?.options },
      { tables: { table: () => null }, limits: { project: [], firm: [] } },
    );
    expect("refused" in missingSheet).toBe(false);
    if (!("refused" in missingSheet)) {
      const rows = missingSheet.spec.sections?.[0]?.rows ?? [];
      expect(rows.find((r) => r[0] === "100% Rated")?.[3]).toBe("Unavailable");
      expect(rows.find((r) => r[0] === "150% Overload")?.[3]).toBe("Unavailable");
    }

    const badItem = afterControls.elements["blk-fp-bad"] as DrawingItem;
    const badSheet = placeCalcSheet(
      afterControls, "plumbing.fire_pump_nfpa20", { options: badItem.block?.calc?.options },
      { tables: { table: () => null }, limits: { project: [], firm: [] } },
    );
    expect("refused" in badSheet).toBe(false);
    if (!("refused" in badSheet)) {
      expect(badSheet.spec.result.label).toContain("FAIL");
      expect(badSheet.evaluation.values.p_ch).toBe(80);
      expect(badSheet.evaluation.values.p_rat).toBe(100);
      expect(badSheet.evaluation.values.p_150).toBe(85);
      expect(badSheet.spec.sections?.[0]?.rows.find((r) => r[0] === "Curve anchor check")?.[5]).toBe("FAIL");
    }

    // Helper to read wet study from a fresh client
    const readWetFresh = async () => {
      const c = await openClient({ person: "fresh-wet-verifier" });
      try {
        const out = await c.call("bim_run_script", {
          model_id: wetModelId,
          script: { source: READ_WET_STUDY_SCRIPT, reads: { all: true, calc: ["plumbing.fire_hydraulics"] } },
        });
        expect(out).toMatchObject({ status: "reported" });
        const entry = (out.report as Array<{ label: string; value: Record<string, unknown> }>).find((r) => r.label === "wet-reopened");
        if (!entry) throw new Error("Missing wet-reopened report entry");
        return entry.value;
      } finally {
        await c.close();
      }
    };

    const flow = 5.6 * Math.sqrt(10);
    const lengthFt = 5000 / 304.8;
    const avail = (s: number, r: number, qTest: number, m: number) => s - (s - r) * (flow / qTest) ** m;
    const demand = (boreIn: number, m: number, dExp: number) => 10 + 4.52 * lengthFt * (flow / 120) ** m / boreIn ** dExp;

    // 2. Baseline in-range (35/18 @ 50 gpm)
    const rBase = await readWetFresh();
    const boreIn = Number(rBase.boreIn);
    const baseCurve = rBase.curve as { status: string; exponent: number; availablePsi: number; entryPsi: number; marginPsi: number };
    const baseExplicit = rBase.explicit as { status: string; supply: { exponent: number; extrapolated: boolean; availablePsiRaw: number; demandPsi: number; marginPsi: number } };
    expect(baseCurve.status).toBe("evaluated");
    expect(baseCurve.exponent).toBe(1.852);
    expect(baseCurve.availablePsi).toBeCloseTo(avail(35, 18, 50, 1.852), 6);
    expect(baseCurve.entryPsi).toBeCloseTo(demand(boreIn, 1.852, 4.8704), 6);
    expect(baseExplicit.status).toBe("PASS");
    expect(baseExplicit.supply.exponent).toBe(1.85);
    expect(baseExplicit.supply.extrapolated).toBe(false);
    expect(baseExplicit.supply.availablePsiRaw).toBeCloseTo(avail(35, 18, 50, 1.85), 6);
    expect(baseExplicit.supply.demandPsi).toBeCloseTo(demand(boreIn, 1.85, 4.87), 6);

    // 3. Supply curve edit above tested flow (35/18 @ 15 gpm < ~17.71 gpm) -> withhold extrapolated pass
    const cAbove = await openClient({ person: "engineer-wet-2", answer: () => "approve" });
    try {
      await previewAndApprove(cAbove.call, wetModelId, updateWetSupplyScript(35, 18, 15, "Synthetic S2 above-range"), { all: true });
    } finally {
      await cAbove.close();
    }
    const rAbove = await readWetFresh();
    expect(rAbove.curve).toMatchObject({ status: "above_range", availablePsi: null, marginPsi: null, residualGpm: 15 });
    expect(rAbove.explicit).toMatchObject({ status: "UNVERIFIED", supply: expect.objectContaining({ extrapolated: true, testFlowGpm: 15 }) });

    // 4. Supply curve edit back in range with higher pressure (45/28 @ 60 gpm) -> verify both methods vs hand calc
    const cStrong = await openClient({ person: "engineer-wet-3", answer: () => "approve" });
    try {
      await previewAndApprove(cStrong.call, wetModelId, updateWetSupplyScript(45, 28, 60, "Synthetic S3 revised"), { all: true });
    } finally {
      await cStrong.close();
    }
    const rStrong = await readWetFresh();
    const strongCurve = rStrong.curve as { status: string; availablePsi: number; marginPsi: number; entryPsi: number };
    const strongExplicit = rStrong.explicit as { status: string; supply: { extrapolated: boolean; availablePsiRaw: number; marginPsi: number } };
    expect(strongCurve.status).toBe("evaluated");
    expect(strongCurve.availablePsi).toBeCloseTo(avail(45, 28, 60, 1.852), 6);
    expect(strongCurve.marginPsi).toBeCloseTo(avail(45, 28, 60, 1.852) - demand(boreIn, 1.852, 4.8704), 6);
    expect(strongExplicit.status).toBe("PASS");
    expect(strongExplicit.supply.extrapolated).toBe(false);
    expect(strongExplicit.supply.availablePsiRaw).toBeCloseTo(avail(45, 28, 60, 1.85), 6);
    expect(strongExplicit.supply.marginPsi).toBeCloseTo(avail(45, 28, 60, 1.85) - demand(boreIn, 1.85, 4.87), 6);
  }, 180_000);
});
