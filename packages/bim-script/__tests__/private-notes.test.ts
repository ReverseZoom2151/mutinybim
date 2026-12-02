/**
 * @jest-environment node
 *
 * #275: `ctx.note({ privateNote })` is saved in the model (on the run's
 * change note), and a script never reads a stored `privateNote`.
 */
import {
  DEFAULT_SETTINGS,
  GRAPH_DETERMINATIONS_FEATURE,
  asElementId,
  exampleRooftopUnit,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, type ScriptOutput } from "../src";

const FEATURES = [GRAPH_DETERMINATIONS_FEATURE];
const STORED_PRIVATE = "STORED-PRIVATE: owner asked to avoid suite 204";

function applyCmd(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy((f) => FEATURES.includes(f), () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function fixtureModel(): ModelState {
  const els: BimElement[] = [
    { id: asElementId("L1"), version: 1, authoredRev: {}, kind: "level", name: "Roof", elevationMm: 4000 } as unknown as BimElement,
    { id: asElementId("type:rtu"), version: 1, authoredRev: {}, kind: "part_type", definition: exampleRooftopUnit() } as unknown as BimElement,
  ];
  let m: ModelState = { modelId: "private-notes", revision: 1 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  m = applyCmd(m, { type: "place_part", partId: "RTU-1", typeId: "type:rtu", levelId: "L1", position: { x: 2000, y: 2000 }, mark: "RTU-1" });
  return applyCmd(m, {
    type: "record_determination",
    determinationId: "DET-RTU-1",
    subject: { kind: "element", id: "RTU-1" },
    key: "curb_location",
    value: "north_bay",
    reasoning: "Centered over the joist line.",
    publicNote: "Centered over structural framing line.",
    privateNote: STORED_PRIVATE,
    decidedBy: "K. Engineer",
    confidence: "high",
  });
}

const READS = { levels: true, kinds: ["part", "part_type", "determination"] };

async function run(def: ReturnType<typeof defineScript>, model = fixtureModel()): Promise<ScriptOutput> {
  return runScript(def, { slice: sliceModel(model, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "private-notes" });
}

function changeNotes(out: ScriptOutput) {
  if (out.kind !== "edits") return [];
  return out.batches.flatMap((b) => b.commands).filter((c): c is Extract<Command, { type: "record_determination" }> => c.type === "record_determination" && c.key === "script.change_note");
}

describe("ctx.note privateNote is saved (#275)", () => {
  it("puts privateNote on the run's change note, and nowhere the agent reads", async () => {
    const out = await run(
      defineScript({
        kind: "layout",
        reads: READS,
        parameters: {},
        run(ctx) {
          ctx.edit({ type: "move_elements", ids: ["RTU-1"], delta: { x: 0, y: -304.8 } });
          ctx.note({ publicNote: "Moved RTU-1 one foot south.", privateNote: "internal remark" });
        },
      }),
    );
    const notes = changeNotes(out);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.publicNote).toBe("Moved RTU-1 one foot south.");
    expect(notes[0]?.privateNote).toBe("internal remark");
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.publicNote).toBe("Moved RTU-1 one foot south.");
    expect(JSON.stringify(out.decisionImpacts ?? [])).not.toContain("internal remark");
  });

  it("keeps the private note when the run also records a decision", async () => {
    const out = await run(
      defineScript({
        kind: "layout",
        reads: READS,
        parameters: {},
        run(ctx) {
          ctx.edit({ type: "move_elements", ids: ["RTU-1"], delta: { x: 0, y: -304.8 } });
          ctx.decisions.record({ subject: { kind: "element", id: "RTU-1" }, key: "isolation", value: "spring_curb", reasoning: "Rotating equipment on the roof.", decidedBy: "K. Engineer" });
          ctx.note({ publicNote: "Moved RTU-1 and recorded its curb.", privateNote: "vendor quote 4412" });
        },
      }),
    );
    const notes = changeNotes(out);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.privateNote).toBe("vendor quote 4412");
  });

  it("saves the script's default private note from defineScript({ notes })", async () => {
    const out = await run(
      defineScript({
        kind: "layout",
        reads: READS,
        parameters: {},
        notes: { publicNote: "Moved RTU-1.", privateNote: "default internal note" },
        run(ctx) {
          ctx.edit({ type: "move_elements", ids: ["RTU-1"], delta: { x: 0, y: -304.8 } });
        },
      }),
    );
    expect(changeNotes(out)[0]?.privateNote).toBe("default internal note");
  });

  it("stops, in words, when a private note has nothing to be saved on", async () => {
    const reportOnly = defineScript({
      kind: "layout",
      reads: READS,
      parameters: {},
      run(ctx) {
        ctx.report("count", ctx.model.ofKind("part").length);
        ctx.note({ privateNote: "nobody keeps this" });
      },
    });
    await expect(run(reportOnly)).rejects.toThrow(/privateNote.*saved/i);
  });
});

describe("scripts never read a stored privateNote (#275)", () => {
  it("leaves privateNote out of the slice, so get, find and ofKind never return it", async () => {
    const model = fixtureModel();
    const slice = sliceModel(model, READS, [], FEATURES);
    expect(JSON.stringify(slice)).not.toContain(STORED_PRIVATE);
    const det = model.elements["DET-RTU-1"];
    expect(det?.kind === "determination" ? det.determination.privateNote : undefined).toBe(STORED_PRIVATE);

    const out = await run(
      defineScript({
        kind: "layout",
        reads: READS,
        parameters: {},
        run(ctx) {
          const raw = ctx.model.get("DET-RTU-1") as unknown as { determination: Record<string, unknown> };
          ctx.report("has", "privateNote" in raw.determination);
          ctx.report("all", JSON.stringify([ctx.model.find("DET-RTU-1"), ctx.model.ofKind("determination")]));
          ctx.report("public", raw.determination.publicNote);
        },
      }),
      model,
    );
    expect(JSON.stringify(out)).not.toContain(STORED_PRIVATE);
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.report?.find((r) => r.label === "has")?.value).toBe(false);
    expect(out.report?.find((r) => r.label === "public")?.value).toBe("Centered over structural framing line.");
  });

  it("stays fail-closed even if a script asks for includePrivateNotes: true on a default slice", async () => {
    const model = fixtureModel();
    const out = await run(
      defineScript({
        kind: "layout",
        reads: READS,
        parameters: {},
        run(ctx) {
          ctx.report("query", ctx.decisions.query({ elementIds: ["RTU-1"], includePrivateNotes: true }));
          ctx.report("storybook", ctx.decisions.storybook({ elementIds: ["RTU-1"], includePrivateNotes: true }));
          ctx.report("why", ctx.decisions.why("RTU-1", { includePrivateNotes: true }));
          ctx.report("dependsOn", ctx.decisions.dependsOn("RTU-1", { includePrivateNotes: true }));
        },
      }),
      model,
    );
    expect(JSON.stringify(out)).not.toContain(STORED_PRIVATE);
  });

  it("exposes stored privateNote across ctx.model and ctx.decisions when the host authorizes includePrivateNotes: true", async () => {
    const model = fixtureModel();
    const authorizedSlice = sliceModel(model, READS, [], FEATURES, {}, { includePrivateNotes: true });
    expect(authorizedSlice.includePrivateNotes).toBe(true);
    expect(JSON.stringify(authorizedSlice)).toContain(STORED_PRIVATE);

    const def = defineScript({
      kind: "layout",
      reads: READS,
      parameters: {},
      run(ctx) {
        const raw = ctx.model.get("DET-RTU-1") as unknown as { determination: Record<string, unknown> };
        ctx.report("get", raw.determination.privateNote);
        ctx.report("query", ctx.decisions.query({ elementIds: ["RTU-1"] })[0]?.privateNote);
        ctx.report("queryPublicOnly", ctx.decisions.query({ elementIds: ["RTU-1"], includePrivateNotes: false })[0]?.privateNote ?? null);
        ctx.report("storybook", ctx.decisions.storybook({ elementIds: ["RTU-1"] }).entries[0]?.privateNote);
        ctx.report("storybookPublicOnly", ctx.decisions.storybook({ elementIds: ["RTU-1"], includePrivateNotes: false }).entries[0]?.privateNote ?? null);
        ctx.report("why", ctx.decisions.why("RTU-1").storybook[0]?.privateNote);
        ctx.report("dependsOn", ctx.decisions.dependsOn("RTU-1").decisions[0]?.privateNote);
      },
    });
    const out = await runScript(def, { slice: authorizedSlice, values: {}, scriptHash: "private-notes-auth" });
    if (out.kind !== "edits") throw new Error("expected edits");
    const byLabel = (label: string) => out.report?.find((r) => r.label === label)?.value;
    expect(byLabel("get")).toBe(STORED_PRIVATE);
    expect(byLabel("query")).toBe(STORED_PRIVATE);
    expect(byLabel("queryPublicOnly")).toBeNull();
    expect(byLabel("storybook")).toBe(STORED_PRIVATE);
    expect(byLabel("storybookPublicOnly")).toBeNull();
    expect(byLabel("why")).toBe(STORED_PRIVATE);
    expect(byLabel("dependsOn")).toBe(STORED_PRIVATE);
  });
});
