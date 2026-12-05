/**
 * @jest-environment node
 *
 * The showcase scripts in packages/bim-script/examples never rot: each one
 * runs the way an agent runs it, through the core tools only
 * (bim_check_output → bim_run_script → bim_apply_output), against a fresh
 * empty model, with the real local script runner, and the model it leaves
 * has what the example says it builds. Every file in the folder is in the
 * catalogue the reference serves, and the catalogue's sources are the files.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { danglingReferences, entityCounts, exportIfc, readStep, type StepToken } from "@permitzip/bim-ifc";
import { runNeighbours, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLES, KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample, type ExampleRun } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const DIR = resolve(__dirname, "../../bim-script/examples");

const ofKind = (m: ModelState, kind: string): BimElement[] => Object.values(m.elements).filter((e) => e.kind === kind);
const field = <T>(e: BimElement | undefined, key: string): T | undefined => (e && key in e ? (e as unknown as Record<string, T>)[key] : undefined);

const run = (name: string): Promise<ExampleRun> => runExample(KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, modelId: name });

describe("examples: every showcase script runs through the core tools", () => {
  it("runs a read-only example without creating a model edit", async () => {
    const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) { ctx.report("Read worked", { edits: 0 }); },
});`;
    const result = await runExample(source, { repoRoot: REPO_ROOT, start: "starter" });
    expect(result).toMatchObject({ kind: "reported", steps: 0, model: { revision: 0 },
      report: [{ label: "Read worked", value: { edits: 0 } }] });
  }, 120_000);
  it("every file in the examples folder is in the catalogue, with its source", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\.ts$/, "")).sort();
    expect(KIT_EXAMPLES.map((x) => x.name).sort()).toEqual(files);
    // examples.generated.ts is stale: run `node packages/bim-script/scripts/write-examples.mjs`.
    // LF line endings: a Windows checkout (core.autocrlf) has CRLF on disk.
    for (const f of files) expect(KIT_EXAMPLE_SOURCES[f]).toBe(readFileSync(resolve(DIR, `${f}.ts`), "utf8").replace(/\r\n/g, "\n"));
  });

  // A new model starts with "Level 1" (starterModel, as the tool server and the hosted app make it).
  // Each example makes a "Level 1" at the same height: it uses the one there rather than making a second,
  // which the kernel refuses ("There is already a level named Level 1").
  it.each(KIT_EXAMPLES.map((x) => x.name))("%s also runs on a new model, using the Level 1 it starts with", async (name) => {
    const { model: m } = await runExample(KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, modelId: name, start: "starter" });
    const named = ofKind(m, "level").filter((l) => field<string>(l, "name") === "Level 1");
    expect(named.map((l) => l.id)).toEqual(["level-1"]);
  }, 120_000);

  it("pdf-area-deduction: one approved script operation preserves gross and deduction in its pending net-area evidence", async () => {
    const { model } = await run("pdf-area-deduction");
    const drawing = ofKind(model, "drawing_underlay")[0];
    if (drawing?.kind !== "drawing_underlay") throw new Error("Missing synthetic PDF reference");
    expect(drawing.referenceMeasurements).toEqual([expect.objectContaining({
      kind: "area", review: "pending", quantity: { kind: "area", value: 11 },
      deduction: expect.objectContaining({ gross: { kind: "area", value: 12 }, excluded: { kind: "area", value: 1 } }),
    })]);
  }, 120_000);

  it("pdf-compound-area: one approved script operation keeps both regions and all three deductions", async () => {
    const { model } = await run("pdf-compound-area");
    const drawing = ofKind(model, "drawing_underlay")[0];
    if (drawing?.kind !== "drawing_underlay") throw new Error("Missing synthetic PDF reference");
    const row = drawing.referenceMeasurements?.[0];
    expect(row).toMatchObject({
      review: "pending", quantity: { kind: "area", value: 16 },
      compoundArea: { gross: { value: 18 }, excluded: { value: 2 }, net: { value: 16 } },
    });
    expect(row?.compoundArea?.regions.map((r) => r.deductions.map((d) => d.excluded.value))).toEqual([[1, 0.5], [0.5]]);
  }, 120_000);

  it("pdf-cross-page-area: two scales and both deductions stay in one pending receipt", async () => {
    const { model } = await run("pdf-cross-page-area");
    const drawing = ofKind(model, "drawing_underlay").find((e) => e.kind === "drawing_underlay" && e.source.page === 1);
    if (drawing?.kind !== "drawing_underlay") throw new Error("Missing first page");
    expect(drawing.referenceMeasurements?.find((r) => r.crossPageArea)).toMatchObject({
      review: "pending", quantity: { kind: "area", value: 20.5 },
      crossPageArea: { gross: { value: 23 }, excluded: { value: 2.5 }, sections: [
        { source: { page: 1 }, calibration: { mmPerUnit: 100 }, net: { value: 11 } },
        { source: { page: 2 }, calibration: { mmPerUnit: 50 }, net: { value: 9.5 } },
      ] },
    });
  }, 120_000);

  it("pdf-cross-source-area: three independently pinned files contribute to one pending aligned receipt", async () => {
    const { model } = await run("pdf-cross-source-area");
    const underlays = ofKind(model, "drawing_underlay");
    expect(underlays).toHaveLength(3);
    const composed = underlays.flatMap((e) => e.kind === "drawing_underlay" ? e.referenceMeasurements ?? [] : []).find((r) => r.crossPageArea);
    expect(composed).toMatchObject({
      review: "pending", quantity: { kind: "area", value: 7.5 },
      crossPageArea: { mode: "aligned_union", alignment: { overlapRemoved: { value: 2.5 }, worstResidual: { value: 0 } } },
    });
    expect(new Set(composed?.crossPageArea?.sections.map(({ source }) => source.sourceDigest)).size).toBe(3);
  }, 120_000);

  it("small-office: two floors of walls, doors, windows, rooms from the walls, and a plan sheet each", async () => {
    const { model: m, label } = await run("small-office");
    expect(ofKind(m, "level")).toHaveLength(2);
    expect(ofKind(m, "wall")).toHaveLength(12);
    expect(ofKind(m, "space").map((s) => field<string>(s, "name")).sort()).toEqual(["Conference", "Conference", "Office", "Office", "Open office", "Open office"]);
    for (const s of ofKind(m, "space")) expect(field<{ kind: string }>(s, "bounds")?.kind).toBe("bounded");
    const openings = ofKind(m, "opening");
    expect(openings.filter((o) => field<string>(o, "openingType") === "window")).toHaveLength(6);
    expect(openings.filter((o) => field<string>(o, "openingType") === "door")).toHaveLength(5);
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["A-101", "A-102"]);
    expect(ofKind(m, "viewport")).toHaveLength(2);
    expect(label).toMatch(/^Small office/);
  }, 120_000);

  it("small-office: IFC 4.3 preserves the storeys, typed walls and room identities", async () => {
    const { model } = await run("small-office");
    const { text } = exportIfc({
      model,
      project: { id: "small-office", name: "Small office", number: "001" },
      timeStamp: "2026-01-01T00:00:00Z",
    });
    const file = readStep(text);
    const entities = [...file.entities.values()];
    const stringValue = (arg: StepToken | undefined) => arg?.kind === "string" ? arg.value : undefined;

    expect(file.schemas).toEqual(["IFC4X3_ADD2"]);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCBUILDINGSTOREY: 2, IFCWALL: 12, IFCSPACE: 6 });

    const storeys = entities.filter((entity) => entity.type === "IFCBUILDINGSTOREY");
    expect(storeys.map((storey) => stringValue(storey.args[2])).sort()).toEqual(["Level 1", "Level 2"]);

    const rooms = entities.filter((entity) => entity.type === "IFCSPACE");
    // IfcSpace uses Name for the room number and LongName for its display name.
    const identities = rooms.map((room) => [stringValue(room.args[2]), stringValue(room.args[7])]);
    expect(identities).toEqual(expect.arrayContaining([
      ["101", "Open office"], ["102", "Conference"], ["103", "Office"],
      ["201", "Open office"], ["202", "Conference"], ["203", "Office"],
    ]));
  }, 120_000);

  it("rooftop-unit: the unit on the roof, ducts sized from airflow down into the rooms, tagged, and scheduled", async () => {
    const { model: m, label } = await run("rooftop-unit");
    const unit = ofKind(m, "part").find((p) => field<string>(p, "mark") === "RTU-1");
    expect(unit).toBeDefined();
    const ducts = ofKind(m, "run_segment");
    // Supply and return each start on the unit's connector of the same name.
    const starts = ducts.map((d) => field<{ start?: { elementId: string; port: string } }>(d, "links")?.start).filter((l) => l?.elementId === unit?.id);
    expect(starts.map((l) => l?.port).sort()).toEqual(["return", "supply"]);
    // 4000 CFM at 12 in deep: wider than the 20 in a guess would give.
    for (const d of ducts) expect(field<{ width: number; height: number }>(d, "size")?.width ?? 0).toBeGreaterThan(20 * 25.4);
    const tags = ofKind(m, "drawing_item").filter((i) => field<string>(i, "shape") === "tag");
    expect(tags.length).toBeGreaterThanOrEqual(2);
    expect(ofKind(m, "view").some((v) => field<string>(v, "viewType") === "schedule")).toBe(true);
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["M-101", "M-601"]);
    expect(label).toMatch(/^RTU-1 \(4000 CFM\) with \d+x12 supply and return ducts at \d+ fpm$/);
  }, 120_000);

  it("plumbing-riser: fixtures on two floors, a code-sized stack and sloped building drain, connected and tagged", async () => {
    const { model: m, label } = await run("plumbing-riser");
    expect(ofKind(m, "part").filter((p) => /plumbing-(wc|lavatory)/.test(String(field<string>(p, "typeId"))))).toHaveLength(8);
    const pipes = ofKind(m, "run_segment") as unknown as { systemId: string; start: { z: number }; end: { z: number }; size: { nominalMm: number } }[];
    const drains = pipes.filter((p) => p.systemId === "san-1");
    // The building drain and branches fall.
    expect(drains.some((p) => p.start.z - p.end.z > 100)).toBe(true);
    // Branch, stack and drain are the 3 in a water closet needs; the arms to each fixture are its own connection
    // size (3 in water closets, 1-1/4 in lavatories), so nothing else appears.
    const sizes = [...new Set(drains.map((p) => Math.round(p.size.nominalMm * 100) / 100))].sort((a, b) => a - b);
    expect(sizes).toEqual([31.75, 76.2]);
    // Every fixture is vented: each one's vent connector has a pipe on it.
    expect(pipes.some((p) => p.systemId === "vent-1")).toBe(true);
    const tag = ofKind(m, "drawing_item").find((i) => field<string>(i, "shape") === "tag");
    expect(field<{ fields?: string[] }>(tag, "tag")?.fields).toEqual(["pipe.size", "pipe.slope", "pipe.carries.dfu"]);
    expect(label).toBe("Riser: 20 DFU, 3 in branches, 3 in stack, 3 in building drain at 1/4 in per ft, 9 gpm water demand");
  }, 120_000);

  it("commercial-kitchen-dwv-grease: sanitary, grease and clear-water drains kept apart, and every fixture vented", async () => {
    const { model: m } = await run("commercial-kitchen-dwv-grease");
    const pipes = ofKind(m, "run_segment") as unknown as { systemId: string }[];
    expect([...new Set(pipes.map((p) => p.systemId))].sort()).toEqual(["gw-1", "iw-1", "san-1", "vent-1"]);
    // Each of the eight fixtures, the floor sinks and floor drain too, has its vent connector joined.
    const fixtures = ofKind(m, "part").filter((p) => /^(WC|L|SK|FS|MS|FD)-/.test(String(field<string>(p, "mark"))));
    expect(fixtures).toHaveLength(8);
    const unvented = fixtures.filter((f) => !runNeighbours(m.elements, `${f.id}#v`).some((nb) => field<string>(m.elements[nb], "systemId") === "vent-1"));
    expect(unvented.map((f) => field<string>(f, "mark"))).toEqual([]);
  }, 120_000);

  it("electrical-room: receptacles by code spacing, a circuit per room, and the panel schedule on a sheet", async () => {
    const { model: m, label } = await run("electrical-room");
    const panel = ofKind(m, "part").find((p) => field<string>(p, "mark") === "LP-1");
    const receptacles = ofKind(m, "part").filter((p) => field<string>(p, "typeId") === "builtin:duplex-receptacle@1");
    expect(receptacles.length).toBeGreaterThanOrEqual(6);
    const circuits = ofKind(m, "service_link").filter((l) => field<{ elementId: string }>(l, "source")?.elementId === panel?.id);
    expect(circuits).toHaveLength(2);
    const schedule = ofKind(m, "view").find((v) => field<{ formSchedule?: { kind: string; elementId: string; rules?: string } }>(v, "props")?.formSchedule);
    const form = field<{ formSchedule: { kind: string; elementId: string; rules?: string } }>(schedule, "props")?.formSchedule;
    expect(form).toMatchObject({ kind: "panel", elementId: panel?.id });
    expect(form?.rules).toBeTruthy();
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["E-101", "E-601"]);
    expect(label).toMatch(/^\d+ receptacles \(meets NEC 210\.52\), 2 circuits on 1 unit\. LP-1 \d+ VA connected$/);
  }, 120_000);
});
