/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { contribute, definePack, installedFirstPartyPacks, PackSet, SPACE_USE_POINT, withPackSet } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { LIVE_LOAD_RATE_KEY, sectionById, structuralLoadPath, type CaseLoads } from "../src";

const FT = 304.8;
const PSF = { floor: 12, roof: 8 } as const;
const LENGTH_FT = 30;
const WIDTH_FT = 20;
const LOWER_FT = 15;
const UPPER_FT = 10;
const E_PSI = 29_000_000;
const FIXTURE = definePack({ id: "gravityproof", version: "1.0.0", kernel: "^1.0.0", name: "Synthetic gravity proof inputs" }, [
  contribute(SPACE_USE_POINT, (["floor", "roof"] as const).map((level) => ({
    id: "gravityproof." + level, revision: 1, name: `Synthetic ${level}`, category: "Fixture",
    rates: [{ key: LIVE_LOAD_RATE_KEY, value: PSF[level], unit: "psf", cite: { code: "Synthetic fixture", edition: null, clause: "hand check", verified: false } }],
  }))),
]);
const SET = PackSet.create([...installedFirstPartyPacks(), FIXTURE]);
const pt = (xFt: number, yFt: number) => ({ x: xFt * FT, y: yFt * FT });
const inScope = <T>(run: () => T): T => withPackSet(SET, () => withUpgradePolicy(() => true, run));
const spanFt = { floor: LENGTH_FT, roof: LENGTH_FT } as const;
const section = { floor: "W16X26", roof: "W18X35" } as const;
const deadPlf = { floor: 26, roof: 35, column: 31 };

function command(model: ModelState, op: Command): ModelState {
  const result = inScope(() => executeCommand(model, op));
  if (!result.ok) throw new Error(`${op.type} failed: ${result.error.message}`);
  return { ...result.model, revision: (model.revision + 1) as Revision };
}

/**
 * Two independently loaded simple spans at every column line. Both levels'
 * columns and footings are authored through the real kernel, not inserted as
 * derived network or synthetic reaction rows.
 */
function frame(): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "ground", name: "Witness ground", elevationMm: 0 },
    { type: "create_level", levelId: "floor", name: "Witness floor", elevationMm: LOWER_FT * FT },
    { type: "create_level", levelId: "roof", name: "Witness roof", elevationMm: (LOWER_FT + UPPER_FT) * FT },
  ];
  for (const [line, y] of [["south", 0], ["north", WIDTH_FT]] as const) {
    for (const [end, x] of [["west", 0], ["east", LENGTH_FT]] as const) {
      const suffix = `${line}-${end}`;
      commands.push(
        { type: "create_element", kind: "component", category: "footing", classId: "struct.footing_pad", elementId: `pad-${suffix}`, levelId: "ground",
          placement: { kind: "point", position: pt(x, y) }, size: { widthMm: 1400, depthMm: 1400 } },
        { type: "create_element", kind: "column", classId: "struct.column_steel", elementId: `lower-${suffix}`, levelId: "ground", topLevelId: "floor",
          placement: { kind: "point", position: pt(x, y) }, values: { "struct.section": "W8X31" } },
        { type: "create_element", kind: "column", classId: "struct.column_steel", elementId: `upper-${suffix}`, levelId: "floor", topLevelId: "roof",
          placement: { kind: "point", position: pt(x, y) }, values: { "struct.section": "W8X31" } },
      );
    }
    for (const levelId of ["floor", "roof"] as const) commands.push(
      { type: "create_element", kind: "beam", classId: "struct.beam_steel", elementId: `${levelId}-${line}`, levelId, label: section[levelId],
        placement: { kind: "line", start: pt(0, y), end: pt(spanFt[levelId], y) }, values: { "struct.section": section[levelId], "struct.elastic_modulus": E_PSI / 1000 } },
    );
  }
  for (const levelId of ["floor", "roof"] as const) commands.push({
    type: "create_element", kind: "slab", classId: levelId === "floor" ? "struct.floor_deck" : "struct.roof_deck", elementId: `deck-${levelId}`, levelId,
    placement: { kind: "area", outline: [pt(0, 0), pt(LENGTH_FT, 0), pt(LENGTH_FT, WIDTH_FT), pt(0, WIDTH_FT)], spanDirectionDeg: 90 },
    size: { thicknessMm: 60 }, values: { "struct.occupancy": `gravityproof.${levelId}` },
  });
  return commands.reduce(command, { modelId: "synthetic-stacked-gravity", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

const liveLbf = (load: CaseLoads) => to(load.live, "lbf");
const run = (model: ModelState) => inScope(() => structuralLoadPath(model));
const close = (actual: number, independent: number) => expect(actual).toBeCloseTo(independent, 5);

function proof(result: ReturnType<typeof run>) {
  const ground = { dead: 0, live: 0, equipment: 0, total: 0 };
  for (const foot of result.footings) for (const key of ["dead", "live", "equipment", "total"] as const) ground[key] += to(foot.load[key], "lbf");
  return ground;
}

function offsetRoofColumn(model: ModelState, topOffsetMm: number): ModelState {
  const col = model.elements["upper-south-west"];
  if (col?.kind !== "column" || col.placement?.kind !== "point") throw new Error("Missing authored point column");
  return command(model, { type: "set_element_placement", elementId: col.id, placement: { ...col.placement, topOffsetMm } });
}

it("reconciles two actually loaded storeys with an independent symmetric-span and ground-force witness", () => {
  const result = run(frame());
  expect(result.unsupportedBeamEnds).toEqual([]);
  expect(result.problems).toEqual([]);
  const reactions = { floor: PSF.floor * WIDTH_FT / 2 * LENGTH_FT / 2, roof: PSF.roof * WIDTH_FT / 2 * LENGTH_FT / 2 };
  for (const beam of result.beams) {
    const level = beam.id.startsWith("floor-") ? "floor" : "roof";
    const lengthIn = spanFt[level] * 12;
    const livePlf = PSF[level] * WIDTH_FT / 2;
    const totalPlf = livePlf + deadPlf[level];
    const I = to(sectionById(section[level])!.ix, "in4");
    // Independent elementary formula in inch-pound units, not a call to simpleBeam().
    const sag = (wPlf: number) => 5 * (wPlf / 12) * lengthIn ** 4 / (384 * E_PSI * I);
    close(to(beam.maxDeflection!, "in"), sag(totalPlf));
    close(to(beam.maxLiveDeflection!, "in"), sag(livePlf));
    close(to(beam.maxDeflectionAt!, "in"), lengthIn / 2);
    close(to(beam.maxMoment, "lbf.ft"), totalPlf * spanFt[level] ** 2 / 8);
    close(liveLbf(beam.startReaction), reactions[level]);
    close(liveLbf(beam.endReaction), reactions[level]);
  }
  for (const support of result.columns) {
    const upper = support.id.startsWith("upper-");
    expect(support.bearsOn).toEqual(upper
      ? { kind: "column", id: support.id.replace("upper-", "lower-") }
      : { kind: "footing", id: support.id.replace("lower-", "pad-") });
    close(liveLbf(support.load), upper ? reactions.roof : reactions.roof + reactions.floor);
  }
  const independentlyAppliedDead = 2 * LENGTH_FT * (deadPlf.floor + deadPlf.roof) + 4 * (LOWER_FT + UPPER_FT) * deadPlf.column;
  const independentlyAppliedLive = LENGTH_FT * WIDTH_FT * (PSF.floor + PSF.roof);
  const ground = proof(result);
  close(ground.live, independentlyAppliedLive);
  close(ground.dead, independentlyAppliedDead);
  close(ground.total, independentlyAppliedDead + independentlyAppliedLive);
  close(ground.equipment, 0);
});

it("uses the modeled vertical bearing, not the shared top-level ID, routing the detached reaction to the unsupported end", () => {
  const model = frame();
  const within = run(offsetRoofColumn(model, -400));
  expect(within.beams.find((beam) => beam.id === "roof-south")?.startColumnId).toBe("upper-south-west");
  expect(within.unsupportedBeamEnds).toEqual([]);
  const beyond = run(offsetRoofColumn(model, -1800));
  const roof = beyond.beams.find((beam) => beam.id === "roof-south");
  expect(roof).toMatchObject({ startColumnId: null, endColumnId: "upper-south-east" });
  expect(beyond.unsupportedBeamEnds).toHaveLength(1);
  const missing = beyond.unsupportedBeamEnds[0]!;
  expect(missing).toMatchObject({ beamId: "roof-south", end: "start" });
  const floorLive = PSF.floor * WIDTH_FT * LENGTH_FT;
  const roofLive = PSF.roof * WIDTH_FT * LENGTH_FT;
  close(to(missing.load.live, "lbf"), roofLive / 4);
  close(proof(beyond).live + to(missing.load.live, "lbf"), floorLive + roofLive);
  const west = beyond.footings.find((footing) => footing.id === "pad-south-west")!;
  close(to(west.load.live, "lbf"), floorLive / 4);
  close(to(roof!.maxLiveDeflection!, "in"), to(within.beams.find((beam) => beam.id === "roof-south")!.maxLiveDeflection!, "in"));
});
