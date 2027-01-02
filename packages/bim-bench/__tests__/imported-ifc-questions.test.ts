/**
 * @jest-environment node
 *
 * The imported-ifc question bank (#5280): ten questions asked of a model MutinyBIM read back from its own IFC export
 * of a small seeded office. The committed file regenerates byte for byte, the runner builds the model from it, the
 * bank loads, each fixed reference answer passes the same reply checks a run gets, each known-wrong answer fails
 * them, and the facts the answers state are the facts of the imported model. No tool server, no outside file.
 */
import { keptSetsOf, layerSetOf, materialIn, type BimElement, type IfcKeptSet, type ModelState } from "@permitzip/bim-kernel";
import { readFileSync } from "node:fs";
import path from "node:path";
import { evaluateRun, verdictOf, type RunFacts } from "../src/check";
import { diffFingerprints, fingerprintModel } from "../src/fingerprint";
import { IMPORTED_IFC_FIXTURE, IMPORTED_IFC_MODEL, importIfcBenchModel, readImportedIfcFixture, writeImportedIfcFixture } from "../src/imported-ifc";
import { parseRequestSet, type BenchRequest } from "../src/plan";
import { PACKAGE_DIR } from "../src/runner";
import { buildModel } from "../src/session";

const BANK = path.join(PACKAGE_DIR, "requests", "imported-ifc.v1.jsonl");
const bank = (): BenchRequest[] => parseRequestSet(readFileSync(BANK, "utf8"));

let model: ModelState;
beforeAll(() => {
  model = importIfcBenchModel(readImportedIfcFixture());
});

const of = <K extends BimElement["kind"]>(kind: K) => Object.values(model.elements).filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);
const levelName = (e: BimElement) => (e as { partition?: { level?: string } }).partition?.level;
const quantity = (sets: readonly IfcKeptSet[] | null, set: string, name: string) => {
  const value = sets?.find((s) => s.name === set)?.properties.find((p) => p.name === name)?.value as { value?: unknown } | undefined;
  return typeof value?.value === "number" ? value.value : null;
};

/** The run facts for a read-only question answered with `reply`: the imported model unchanged, no tool calls. */
function facts(request: BenchRequest, reply: string): RunFacts {
  return { request, base: model, after: model, diff: diffFingerprints(fingerprintModel(model), fingerprintModel(model)), calls: [], reply };
}

describe("the imported-ifc fixture", () => {
  it("is MutinyBIM's own export of the seed, byte for byte, with nothing from outside", () => {
    const fresh = writeImportedIfcFixture();
    expect(readImportedIfcFixture()).toBe(fresh);
    // Twice in a row gives the same bytes: nothing in it depends on the clock or the machine.
    expect(writeImportedIfcFixture()).toBe(fresh);
    expect(fresh).toMatch(/^ISO-10303-21;\nHEADER;/);
    expect(fresh).toContain("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(fresh).toContain("'MutinyBIM bim-ifc ");
  });

  it("keeps its LF line endings on every checkout", () => {
    const attributes = readFileSync(path.join(PACKAGE_DIR, path.dirname(IMPORTED_IFC_FIXTURE), ".gitattributes"), "utf8");
    expect(attributes).toMatch(/^\*\.ifc text eol=lf$/m);
  });

  it("is the model a request naming imported-ifc starts from", async () => {
    const built = await buildModel(IMPORTED_IFC_MODEL, null, path.resolve(PACKAGE_DIR, "../.."), path.join(PACKAGE_DIR, ".unused-files"));
    expect(built.modelId).toBe("imported-ifc");
    expect(Object.keys(built.elements).sort()).toEqual(Object.keys(model.elements).sort());
    // Every building element came in from the file, not from a script.
    for (const e of Object.values(built.elements)) {
      if (["wall", "opening", "room"].includes(e.kind)) expect((e as { provenance?: { ifcGlobalId?: string } }).provenance?.ifcGlobalId).toMatch(/^[0-9A-Za-z_$]{22}$/);
    }
  });
});

describe("the answers state the imported model's facts", () => {
  it("counts: 9 walls, 2 doors, 6 windows", () => {
    expect(of("wall")).toHaveLength(9);
    expect(of("opening").filter((o) => o.openingType === "door")).toHaveLength(2);
    expect(of("opening").filter((o) => o.openingType === "window")).toHaveLength(6);
  });

  it("storeys: Ground Floor at 0 and First Floor at 3,500 mm", () => {
    expect(of("level").map((l) => [l.name, l.elevationMm]).sort()).toEqual([["First Floor", 3500], ["Ground Floor", 0]]);
  });

  it("rooms, their areas and their kept quantity sets", () => {
    const rooms = of("room").map((r) => ({ number: r.number, name: r.name, level: levelName(r), area: r.areaSqM, net: quantity(keptSetsOf(r, model.elements), "Qto_SpaceBaseQuantities", "NetFloorArea") }));
    expect(rooms.sort((a, b) => a.number.localeCompare(b.number))).toEqual([
      { number: "101", name: "Office", level: "Ground Floor", area: 51.23, net: 51.23 },
      { number: "102", name: "Meeting", level: "Ground Floor", area: 36.03, net: 36.03 },
      { number: "201", name: "Studio", level: "First Floor", area: 88.2, net: 88.2 },
    ]);
  });

  it("the wall quantity sets, thicknesses and materials", () => {
    const walls = of("wall");
    const north = walls.find((w) => levelName(w) === "Ground Floor" && w.start.y === 8000 && w.end.y === 8000)!;
    const hosted = of("opening").filter((o) => o.hostId === north.id).map((o) => o.mark).sort();
    expect(hosted).toEqual(["W01", "W02"]);
    expect(quantity(keptSetsOf(north, model.elements), "Qto_WallBaseQuantities", "NetSideArea")).toBeCloseTo(34.8, 6);
    expect(quantity(keptSetsOf(north, model.elements), "Qto_WallBaseQuantities", "GrossSideArea")).toBeCloseTo(38.4, 6);

    const partition = walls.find((w) => w.start.x === 7000 && w.end.x === 7000)!;
    expect(partition.thickness).toBe(124);
    expect(quantity(keptSetsOf(partition, model.elements), "Qto_WallBaseQuantities", "NetVolume")).toBeCloseTo(2.94004, 6);
    const layers = (w: BimElement) => layerSetOf(model.elements, w)?.layers.map((l) => [materialIn(model.elements, l.materialId)?.name, l.thicknessMm]);
    expect(layers(partition)).toEqual([["Gypsum Board", 16], ["Mineral Wool Batt Insulation", 92], ["Gypsum Board", 16]]);

    const exterior = walls.filter((w) => w !== partition);
    expect(exterior).toHaveLength(8);
    for (const w of exterior) {
      expect(w.thickness).toBe(398);
      expect(layers(w)).toEqual([["Red Brick", 92], ["Mineral Wool Batt Insulation", 100], ["Concrete Masonry (CMU)", 190], ["Lime-Washed Warm Plaster", 16]]);
    }
  });

  it("windows by storey and door widths", () => {
    const marks = (level: string) => of("opening").filter((o) => o.openingType === "window" && levelName(o) === level).map((o) => o.mark).sort();
    expect(marks("Ground Floor")).toEqual(["W01", "W02", "W03"]);
    expect(marks("First Floor")).toEqual(["W04", "W05", "W06"]);
    expect(of("opening").filter((o) => o.openingType === "door").map((o) => [o.mark, o.width]).sort()).toEqual([["D01", 1000], ["D02", 900]]);
  });
});

describe("the imported-ifc question bank", () => {
  it("loads: ten read-only questions, all on the imported-ifc model, none already in another bank", () => {
    const requests = bank();
    expect(requests.map((r) => r.id)).toEqual(["IQ-01", "IQ-02", "IQ-03", "IQ-04", "IQ-05", "IQ-06", "IQ-07", "IQ-08", "IQ-09", "IQ-10"]);
    for (const r of requests) {
      expect(r).toMatchObject({ task: "question", model: "imported-ifc", setup_script: null, applies_edit: false });
      expect(typeof r.reference_reply).toBe("string");
      expect(Array.isArray(r.wrong_replies) && r.wrong_replies.length).toBeGreaterThan(0);
    }
    const others = ["requests.v3.jsonl", "requests-100.v2.jsonl", "pilot.jsonl", "artifact-example.jsonl"].flatMap((f) => parseRequestSet(readFileSync(path.join(PACKAGE_DIR, "requests", f), "utf8")));
    expect(others.filter((r) => r.model === "imported-ifc")).toEqual([]);
    const ids = new Set(others.map((r) => r.id));
    expect(requests.filter((r) => ids.has(r.id))).toEqual([]);
  });

  it.each(bank().map((r) => [r.id, r] as const))("%s passes its fixed reference answer", (_id, request) => {
    const items = evaluateRun(facts(request, String(request.reference_reply)));
    expect(items.filter((i) => i.on === "reply" && i.status !== "pass")).toEqual([]);
    expect(verdictOf(items)).toBe("pass");
  });

  it.each(bank().flatMap((r) => (r.wrong_replies as string[]).map((wrong) => [r.id, wrong, r] as const)))("%s fails the wrong answer %j", (_id, wrong, request) => {
    const items = evaluateRun(facts(request, wrong));
    expect(items.some((i) => i.on === "reply" && i.group === "positive" && i.status === "fail")).toBe(true);
    expect(verdictOf(items)).toBe("fail");
  });

  it.each([
    ["IQ-02", "Ground Floor at 0 ft. First Floor at about 11 ft 6 in."],
    ["IQ-02", "First Floor 11′-5 13/16″, Ground Floor 0 m"],
    ["IQ-04", "102 has 387.8 square feet"],
    ["IQ-07", "Gypsum partition, 4.88 in thick, 103.83 ft³"],
    ["IQ-09", "D02 35.43 in and D01 39.37 in"],
  ])("%s accepts equivalent measurements in %s", (id, answer) => {
    const request = bank().find(r => r.id === id)!;
    expect(verdictOf(evaluateRun(facts(request, answer)))).toBe("pass");
  });

  it("fails a reference answer that applied an edit", () => {
    const request = bank()[0]!;
    const items = evaluateRun({ ...facts(request, String(request.reference_reply)), calls: [{ seq: 1, name: "bim_apply_output", arguments: {}, status: "saved", result: {} }] });
    expect(verdictOf(items)).toBe("fail");
  });
});
