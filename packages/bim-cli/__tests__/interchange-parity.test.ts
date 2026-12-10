/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { runMutiny, type MutinyIo } from "../src/cli";
import { compareBounds, interchangeParity } from "@permitzip/bim-script/interchange-parity";
import { modelFileText } from "../src/model-file";

function build(commands: readonly Command[]): ModelState {
  installFirstPartyAddOns();
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { modelId: "parity-sample", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

/** Two walls on two levels, away from the origin, and a door in the first. */
const SAMPLE = build([
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3500 },
  { type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 1000, y: 2000 }, end: { x: 7000, y: 2000 } } },
  { type: "create_element", elementId: "w2", levelId: "L2", kind: "wall", size: { thicknessMm: 150, heightMm: 2800 },
    placement: { kind: "line", start: { x: 1000, y: 2000 }, end: { x: 1000, y: 6000 } } },
  { type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D-01", hostId: "w1", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } },
]);

it("reads each element back from the written IFC and DXF in model millimetres and classes what each keeps", () => {
  const report = interchangeParity(SAMPLE, ["w1", "w2", "d1"]);
  expect(report).toMatchObject({
    modelId: "parity-sample", revision: SAMPLE.revision, toleranceMm: 1, frame: "model_mm_internal_origin",
    ifc: { schema: "IFC4X3_ADD2", units: { class: "preserved" } },
    dxf: { unit: "mm", units: { class: "preserved" } },
  });
  const [w1, w2, d1] = report.elements;
  // The native boxes are where the model puts them, not centred: the second wall sits on Level 2.
  expect(w1!.native.boundsMm).toEqual({ min: { x: 1000, y: 1900, z: 0 }, max: { x: 7000, y: 2100, z: 3000 } });
  expect(w2!.native.boundsMm).toEqual({ min: { x: 925, y: 2000, z: 3500 }, max: { x: 1075, y: 6000, z: 6300 } });
  expect(d1!.native.boundsMm).toMatchObject({ min: { x: 2550, z: 0 }, max: { x: 3450, z: 2100 } });

  for (const row of report.elements) {
    expect(row.ifc.identity.class).toBe("preserved");
    expect(row.ifc.geometry).toMatchObject({ class: "within_tolerance", boundsMm: row.native.boundsMm });
    expect(row.ifc.relationships.class).toBe("preserved");
    expect(row.ifc.metadata.class).toBe("preserved");
    // The DXF keeps the shape and the drawing unit, and nothing that says what or where the element is.
    expect(row.dxf.geometry).toMatchObject({ class: "within_tolerance", boundsMm: row.native.boundsMm });
    expect(row.dxf.identity.class).toBe("not_carried");
    expect(row.dxf.relationships.class).toBe("not_carried");
    expect(row.dxf.metadata).toMatchObject({ class: "reduced" });
  }
  expect(w1!.ifc.relationships.detail).toContain("storey Level 1");
  expect(w2!.ifc.relationships.detail).toContain("storey Level 2");
  expect(d1!.ifc.relationships.detail).toContain(`fills an opening in w1 (${w1!.ifc.globalId})`);
  expect(d1!.ifc.metadata.detail).toContain("IfcDoor named D-01");
  expect(w1!.dxf.metadata.detail).toContain("A-WALL");
  expect(d1!.dxf.metadata.detail).toContain("A-DOOR");
  expect(report.summary).toEqual({
    ifc: { identity: { preserved: 3 }, geometry: { within_tolerance: 3 }, relationships: { preserved: 3 }, metadata: { preserved: 3 } },
    dxf: { identity: { not_carried: 3 }, geometry: { within_tolerance: 3 }, relationships: { not_carried: 3 }, metadata: { reduced: 3 } },
  });
  // With the exporter's defaults, a one-element DXF is centred, so it leaves the model frame: reported, not hidden.
  expect(report.dxf.defaultFrame).toMatchObject({ class: "lost", deviationMm: 4000, detail: expect.stringContaining("centerAtOrigin: false") });
  expect(report.dxf.defaultFrame.boundsMm).toEqual({ min: { x: -3000, y: -100, z: 0 }, max: { x: 3000, y: 100, z: 3000 } });
  // Same model, same report.
  expect(interchangeParity(SAMPLE, ["d1", "w1", "w2"]).ifc.sha256).toBe(report.ifc.sha256);
});

it("classes a box that moved, one it couldn't read, and refuses what it can't compare", () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1000, y: 200, z: 3000 } };
  expect(compareBounds(box, { ...box, max: { ...box.max, z: 3000.4 } }, 1, null)).toMatchObject({ class: "within_tolerance", deviationMm: 0.4 });
  expect(compareBounds(box, { ...box, min: { ...box.min, x: 250 } }, 1, null)).toMatchObject({ class: "outside_tolerance", deviationMm: 250 });
  expect(compareBounds(box, null, 1, "a curved surface")).toEqual({ class: "unreadable", detail: "a curved surface" });

  expect(() => interchangeParity(SAMPLE, [])).toThrow(/1 to 20/);
  expect(() => interchangeParity(SAMPLE, ["w1", "nope"])).toThrow(/no element nope/);
  expect(() => interchangeParity(SAMPLE, ["L1"])).toThrow(/no 3D shape/);
  expect(() => interchangeParity(SAMPLE, ["w1"], 0)).toThrow(/positive tolerance/);
});

it("refuses partial slices and provisional edits instead of reporting saved exchange evidence", async () => {
  const partial = defineScript({
    kind: "layout",
    reads: { ids: ["w1"] },
    async run(ctx) {
      await documents.interchangeParity(ctx, { elements: ["w1"] });
    },
  });
  const provisional = defineScript({
    kind: "layout",
    reads: { all: true },
    async run(ctx) {
      ctx.edit({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7000 });
      await documents.interchangeParity(ctx, { elements: ["w1"] });
    },
  });
  for (const script of [partial, provisional]) {
    const slice = sliceModel(SAMPLE, script.manifest.reads);
    await expect(runScript(script, { slice, values: {}, scriptHash: "interchange-basis" }))
      .rejects.toThrow(/complete, unedited saved model/);
  }
  expect(SAMPLE.elements.L3).toBeUndefined();
});

it("runs as mutiny parity on a model file without writing anything", async () => {
  const disk = new Map([["model.json", new TextEncoder().encode(modelFileText(SAMPLE))]]);
  async function run(argv: readonly string[]) {
    let stdout = "", stderr = "";
    const io: MutinyIo = {
      repoRoot: "not-used", readFile: async () => { throw new Error("unscoped read"); },
      readFileIfExists: async (name) => disk.get(name) ?? null,
      writeFile: async () => { throw new Error("parity must not write"); },
      stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
    };
    return { code: await runMutiny(argv, io), stdout, stderr };
  }
  const text = await run(["parity", "model.json", "--ids", "w1,d1"]);
  expect(text).toMatchObject({ code: 0, stderr: "" });
  expect(text.stdout).toContain("IFC: identity 2 preserved; geometry 2 within tolerance; relationships 2 preserved; metadata 2 preserved.");
  expect(text.stdout).toContain("DXF: identity 2 not carried; geometry 2 within tolerance; relationships 2 not carried; metadata 2 reduced.");
  expect(text.stdout).toContain("doesn't claim either exchange is lossless");
  const json = await run(["parity", "model.json", "--ids", "w2", "--tolerance-mm", "0.5", "--json"]);
  expect(JSON.parse(json.stdout)).toMatchObject({ toleranceMm: 0.5, elements: [{ id: "w2", level: "Level 2" }] });
  expect(await run(["parity", "model.json", "--ids", "L1"])).toMatchObject({ code: 1, stderr: expect.stringContaining("no 3D shape") });
  expect(await run(["parity", "model.json"])).toMatchObject({ code: 2 });
  expect([...disk.keys()]).toEqual(["model.json"]);
});
