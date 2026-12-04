/** @jest-environment node */
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { measure } from "@permitzip/bim-units";
import {
  acceptDrawingCoordinates, asElementId, asRevision, coordinationElementInput, DEFAULT_SETTINGS, drawingSiteAlignment,
  draftCoordinationResponsibilities, intakeDrawing, planCommit, siteOf, withUpgradePolicy, type Command, type DrawingCoordinateSetup, type ModelState, type PenetrationRequestSpec,
} from "@permitzip/bim-kernel";
import { runCadCoordinationCommand } from "../src/cad-coordination";
import { modelFileText } from "../src/model-file";

const at = "2026-12-04T00:00:00.000Z";
const frame = { modelId: "local-coordination", levelId: "L1" };
const point = (x: number, y: number, z = 0) => ({ x, y, z });
const source = { key: "structural/S101", revision: "01", name: "Framing sketch", discipline: "structural", status: "current", format: "dxf" } as const;
let intent = 0;

function edit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => planCommit(model, [], { command, baseRevision: model.revision, idempotencyKey: `cad-cli-proof-${++intent}`, actor: { id: "local", name: "Local", kind: "human" } }, () => at));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function bytes(offset: number): Uint8Array {
  return new TextEncoder().encode([0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    0, "LINE", 5, "A8", 8, "FRAMING", 10, 0, 20, offset, 11, 1000, 21, offset, 0, "ENDSEC", 0, "EOF", ""].join("\n"));
}

test("local CLI persists exact review, native replacement and accepted-only schedule across invocations", async () => {
  const temp = path.resolve(os.tmpdir());
  const dir = await mkdtemp(path.join(temp, "mutiny-cad-coord-"));
  const file = (name: string) => path.join(dir, name);
  const plain = file("before.model.json");
  const project = file("review.cad.json");
  let writeId = 0;
  const put = async (target: string, value: unknown) => writeFile(target, JSON.stringify(value));
  const text = (target: string) => readFile(target, "utf8");
  const saved = async () => JSON.parse(await text(project));
  try {
    let m: ModelState = { modelId: frame.modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = edit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = edit(m, { type: "create_zone", zoneId: "local-interface-zone", name: "Sample foundation interface", purpose: "structural_load_area",
      outline: { levelId: "L1", outline: [point(0,0),point(1200,0),point(1200,1000),point(0,1000)] } });
    m = edit(m, { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 100, y: 40 }, end: { x: 800, y: 40 } }, size: { thicknessMm: 20 } });
    m = edit(m, { type: "save_part_types", label: "Sample inlet", types: [{ typeId: "fixture-unit-type", definition: {
      familyName: "Sample unit", typeName: "Training only", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      connectors: [{ id: "in", label: "Inlet", shape: "rect", domain: "duct", systemKind: "return_air",
        width: 300, height: 200, position: [10, 0, 100], direction: [1, 0, 0] }],
      geometry: [{ kind: "box", center: [0, 0, 150], size: [400, 400, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
      tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
    } }] });
    m = edit(m, { type: "place_part", partId: "fixture-unit", typeId: "fixture-unit-type", levelId: "L1",
      position: { x: 260, y: 1400 }, offsetMm: 500, mark: "UNIT-01" });
    await writeFile(plain, modelFileText(m));
    const original = await text(plain);
    const setup: DrawingCoordinateSetup = { frame, sourceUnit: "mm", sourceOrigin: point(0, 0), modelOriginMm: point(0, 0), rotationDeg: 0,
      site: drawingSiteAlignment(siteOf(m), "Synthetic datum"), tolerance: { value: 1, unit: "mm" }, controlPoints: [
        { id: "A", source: point(0, 0), expectedSharedMm: { eastWest: 0, northSouth: 0, elevation: 0 } },
        { id: "B", source: point(1000, 0), expectedSharedMm: { eastWest: 1000, northSouth: 0, elevation: 0 } },
        { id: "C", source: point(0, 1000), expectedSharedMm: { eastWest: 0, northSouth: 1000, elevation: 0 } },
      ] };
    async function drawing(revision: string, offset: number) {
      const input = bytes(offset);
      const raw = file(`source-${revision}.dxf`);
      const pin = file(`receipt-${revision}.json`);
      const coordinates = file(`coordinates-${revision}.json`);
      const receipt = await intakeDrawing({ source: { ...source, revision }, bytes: input }, { async savePinnedDrawing() {} });
      await Promise.all([writeFile(raw, input), put(pin, receipt), put(coordinates, acceptDrawingCoordinates(receipt, setup, "reviewer"))]);
      return ["--receipt", pin, "--coordinates", coordinates, "--bytes", raw];
    }
    const first = await drawing("01", 0);
    const second = await drawing("02", 40);
    const targets = file("targets.json");
    await put(targets, [{ elementId: "wall", role: "structural", envelope: { min: point(100, 30, -1), max: point(800, 50, 300) } }]);

    async function run(action: string, ...args: string[]) {
      const out: string[] = [], err: string[] = [];
      const code = await runCadCoordinationCommand([action, project, ...args, "--json"], {
        async readFileIfExists(f) { try { return await readFile(f); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; } },
        async writeFile(f, contents) { const tempFile = file(`atomic-${++writeId}`); await writeFile(tempFile, contents, { flag: "wx" }); await rename(tempFile, f); },
        stdout: (value) => out.push(value), stderr: (value) => err.push(value), now: () => at,
      });
      return { code, value: out[0] ? JSON.parse(out[0]) : null, err: err.join("\n") };
    }
    async function ok(action: string, ...args: string[]) {
      const result = await run(action, ...args);
      if (result.code !== 0) throw new Error(`${action}: ${result.err}`);
      return result.value;
    }

    expect(await run("init", "--model", plain, ...first.slice(0, -1), second.at(-1)!, "--underlay", "before")).toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
    const initial = await ok("init", "--model", plain, ...first, "--underlay", "before");
    expect(await text(plain)).toBe(original);
    const baseline = (await saved()).model as ModelState;
    expect(baseline.elements.before).toMatchObject({ kind: "drawing_underlay", source: { ref: `${initial.pin.receiptId}/${initial.pin.coordinateSetupId}` } });
    const itemFile = file("opening.json");
    function opening(head: ModelState, pin: unknown, x: number) {
      const host = coordinationElementInput(head, "main", asElementId("wall"))!;
      return { id: "sleeve", title: "Coordinated sleeve", kind: "opening", ownerId: "casey", discipline: "mechanical", location: { ...frame, atMm: point(x, 40, 100) },
        opening: { mark: "O-01", host: { modelId: frame.modelId, lineageId: "main", elementId: "wall" }, profile: { kind: "circle", diameterMm: 100 } },
        inputs: [host, { kind: "drawing", pin }], origin: { reviewId: "drawing-citation", changeId: "frame-shift" } };
    }
    await put(itemFile, opening(baseline, initial.pin, 220));
    const tracked = await ok("track", "--item", itemFile);
    expect((await ok("schedule")).rows).toEqual([]);
    const accepted = await ok("decide", "--id", "sleeve", "--basis", tracked.basisId, "--version", String(tracked.version), "--decision", "accepted", "--by", "reviewer", "--note", "Accepted existing opening.");
    expect((await ok("schedule")).rows[0]).toMatchObject({ mark: "O-01", ownerId: "casey", location: { atMm: { x: 220 } } });

    const preview = await ok("review", ...second, "--grid-mm", "0.001", "--targets", targets);
    expect(preview).toMatchObject({ applied: false, review: { changes: [{ kind: "moved", impacts: [{ ref: { elementId: "wall" }, reasons: ["intersects_after"] }] }] },
      registerImpact: { scheduleWouldExclude: [{ id: "sleeve", openingMark: "O-01", current: "accepted", afterReplacement: "stale" }] } });
    expect((await ok("status")).pendingRegisterImpact).toEqual(preview.registerImpact);
    expect((await ok("schedule")).rows).toHaveLength(1);
    expect((await saved()).model).toEqual(baseline);
    const beforeWrong = await text(project);
    expect(await run("replace", "--accept", "wrong", "--by", "reviewer", "--note", "Reviewed.", "--underlay", "after")).toMatchObject({ code: 1, err: expect.stringContaining("exact review ID") });
    expect(await text(project)).toBe(beforeWrong);

    expect(() => edit(baseline, { type: "edit_underlay", underlayId: "before", modelAt: { x: 25, y: 0 } })).toThrow(/review a new alignment/i);
    // A snapshot from an older writer can still carry altered placement. It must not be adopted.
    const storedUnderlay = baseline.elements.before;
    if (storedUnderlay?.kind !== "drawing_underlay" || !storedUnderlay.calibration) throw new Error("Missing calibrated test underlay.");
    const alteredCalibration: ModelState = { ...baseline, revision: asRevision(Number(baseline.revision) + 1), elements: {
      ...baseline.elements, before: { ...storedUnderlay, calibration: { ...storedUnderlay.calibration, modelOrigin: { x: 25, y: 0 } } },
    } };
    const wrongModel = file("wrong.model.json");
    await writeFile(wrongModel, modelFileText(alteredCalibration));
    expect(await run("refresh", "--model", wrongModel)).toMatchObject({ code: 1, err: expect.stringContaining("calibration changed") });
    expect(await text(project)).toBe(beforeWrong);

    const moved = edit(baseline, { type: "move_elements", ids: ["wall"], delta: { x: 0, y: 1 } });
    const modelUpdate = file("updated.model.json");
    await writeFile(modelUpdate, modelFileText(moved));
    await ok("refresh", "--model", modelUpdate);
    expect((await ok("schedule")).rows).toEqual([]);
    expect(await ok("status")).toMatchObject({ pendingStale: true, items: [{ basis: { ownerId: "casey", origin: { changeId: "frame-shift" } }, standing: { status: "stale", problems: [{ reason: "changed" }] } }] });
    expect(await run("replace", "--accept", preview.approvalId, "--by", "reviewer", "--note", "Reviewed.", "--underlay", "after")).toMatchObject({ code: 1, err: expect.stringContaining("model changed after this review") });
    const beforeNewItem = await ok("review", ...second, "--grid-mm", "0.001", "--targets", targets);
    const priorDraft = opening(moved, initial.pin, 220);
    await put(itemFile, { ...priorDraft, id: "another-opening", opening: { ...priorDraft.opening, mark: "O-02" } });
    await ok("track", "--item", itemFile);
    expect(await run("replace", "--accept", beforeNewItem.approvalId, "--by", "reviewer", "--note", "Reviewed.", "--underlay", "after")).toMatchObject({
      code: 1, err: expect.stringContaining("coordination register changed after this review"),
    });
    const verified = await ok("review", ...second, "--grid-mm", "0.001", "--targets", targets);
    const landed = await ok("replace", "--accept", verified.approvalId, "--by", "reviewer", "--note", "Reviewed the new underlay.", "--underlay", "after");
    expect(landed).toMatchObject({ applied: true, revision: Number(moved.revision) + 1, previousUnderlay: "before" });
    const store = await saved();
    expect(store.model.elements.before).toMatchObject({ hidden: true });
    expect(store.model.elements.after).toMatchObject({ kind: "drawing_underlay" });
    expect(store.model.elements.wall).toEqual(moved.elements.wall);
    expect(store.drawing.history).toHaveLength(1);
    expect(store.prior[0].receipt.id).toBe(initial.pin.receiptId);
    expect((await ok("schedule")).rows).toEqual([]);

    await put(itemFile, opening(store.model, landed.pin, 270));
    const reopened = await ok("reopen", "--id", "sleeve", "--basis", accepted.basisId, "--version", String(accepted.version), "--item", itemFile, "--by", "reviewer", "--note", "Move sleeve with revised drawing.");
    expect((await ok("schedule")).rows).toEqual([]);
    await ok("decide", "--id", "sleeve", "--basis", reopened.basisId, "--version", String(reopened.version), "--decision", "accepted", "--by", "reviewer", "--note", "Accepted revised position.");
    const schedule = file("openings.json");
    await ok("schedule", "--out", schedule);
    expect(JSON.parse(await text(schedule)).rows).toMatchObject([{ mark: "O-01", ownerId: "casey", location: { atMm: { x: 270 } }, acceptedBy: "reviewer" }]);
    expect((await ok("status")).items[0].decisions.map((record: { basis: { location: { atMm: { x: number } } } }) => record.basis.location.atMm.x)).toEqual([220, 270, 270]);
    const modelExport = file("accepted.model.json");
    await ok("model", "--out", modelExport);
    expect(JSON.parse(await text(modelExport))).toEqual(store.model);
    expect(await text(plain)).toBe(original);

    const requestFile = file("penetration-request.json");
    const mm = (value: number) => measure("length", value, "mm");
    const request: PenetrationRequestSpec & { pinActiveDrawing: boolean } = {
      id: "asset-inlet", mark: "PN-01", title: "Unit inlet interface", ownerId: "lead", discipline: "mechanical",
      lineageId: "main", levelId: "L1", hostId: "wall", equipmentId: "fixture-unit", inlet: { elementId: "fixture-unit", portId: "in" },
      at: { x: mm(250), y: mm(41), z: mm(100) }, size: { kind: "circle", diameter: mm(120) },
      tolerance: mm(15), requestedBy: "Sample supplier", requestedAt: at, reason: "Confirm the provisional positions.",
      sleeveOwnerId: "sleeve-owner", firestopOwnerId: "firestop-owner", pinActiveDrawing: true,
    };
    await put(requestFile, request);
    const provisional = await ok("track", "--penetration", requestFile);
    expect(provisional.basis.inputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "element", elementId: "fixture-unit", port: expect.objectContaining({ id: "in", atMm: point(270, 1400, 600) }) }),
      expect.objectContaining({ kind: "drawing", pin: expect.objectContaining({ source: expect.objectContaining({ revision: "02" }) }) }),
    ]));
    const scheduled = async () => (await ok("schedule")).rows.map((entry: { mark: string }) => entry.mark);
    expect(await scheduled()).toEqual(["O-01"]);
    const accept = (item: { basisId: string; version: number }) => ok("decide", "--id", "asset-inlet", "--basis", item.basisId, "--version", String(item.version),
      "--decision", "accepted", "--by", "reviewer", "--note", "Accepted this pinned inlet and host.");
    const approved = await accept(provisional);
    expect(await scheduled()).toEqual(["O-01", "PN-01"]);

    const inletMoved = edit(store.model, { type: "move_elements", ids: ["fixture-unit"], delta: { x: 4, y: 0 } });
    await writeFile(modelUpdate, modelFileText(inletMoved));
    await ok("refresh", "--model", modelUpdate);
    expect(await scheduled()).toEqual(["O-01"]);
    expect((await ok("status")).items.find((row: { basis: { id: string } }) => row.basis.id === "asset-inlet").standing).toMatchObject({
      status: "stale", problems: expect.arrayContaining([expect.objectContaining({ reason: "changed", input: expect.objectContaining({ port: expect.objectContaining({ id: "in" }) }) })]),
    });
    await put(requestFile, { ...request, pinActiveDrawing: false });
    expect(await run("reopen", "--id", "asset-inlet", "--basis", approved.basisId, "--version", String(approved.version),
      "--penetration", requestFile, "--by", "reviewer", "--note", "Try without the structural drawing.")).toMatchObject({
      code: 1, err: expect.stringContaining("reviewed source drawings pinned"),
    });
    await put(requestFile, request);
    const reopenedInlet = await ok("reopen", "--id", "asset-inlet", "--basis", approved.basisId, "--version", String(approved.version),
      "--penetration", requestFile, "--by", "reviewer", "--note", "Review the moved inlet even inside tolerance.");
    expect(await scheduled()).toEqual(["O-01"]);
    await accept(reopenedInlet);
    expect(await scheduled()).toEqual(["O-01", "PN-01"]);

    const hostReissue = await ok("review", ...(await drawing("03", 62)), "--grid-mm", "0.001", "--targets", targets);
    expect(hostReissue.registerImpact.scheduleWouldExclude).toEqual(expect.arrayContaining([
      expect.objectContaining({ openingMark: "PN-01", afterReplacement: "stale" }),
    ]));
    expect(await scheduled()).toEqual(["O-01", "PN-01"]);
    await ok("replace", "--accept", hostReissue.approvalId, "--by", "reviewer", "--note", "Accept local host drawing only.", "--underlay", "third");
    expect(await scheduled()).toEqual([]);
    expect((await ok("status")).items.find((row: { basis: { id: string } }) => row.basis.id === "asset-inlet").standing).toMatchObject({
      status: "stale", problems: [{ reason: "changed", input: { kind: "drawing", pin: { source: { revision: "02" } } } }],
    });
    const responsibilityHead = (await saved()).model as ModelState;
    const interfaceHost = coordinationElementInput(responsibilityHead, "main", asElementId("wall"))!;
    const responsibility = draftCoordinationResponsibilities(responsibilityHead, { kind:"finding", id:"F29", title:"Foundation interface", ownerId:"lead",
      discipline:"structural",location:{...frame,atMm:point(500,500)},inputs:[interfaceHost] }, {
      zoneId:"local-interface-zone",lineageId:"main",parties:[{id:"s",name:"Sample supplier"},{id:"c",name:"Sample customer"}],
      claims:[{role:"supply",state:"unresolved",candidates:["s","c"],note:"Neither was assigned."},
        {role:"design",state:"named",partyId:"c",note:"Sample design nomination."},
        {role:"install",state:"unresolved",candidates:[],note:"No installer."},
        {role:"verify",state:"unresolved",candidates:[],note:"No verifier."}],
      deliverables:[{id:"reaction-schedule",name:"Equipment reactions",role:"design",state:"missing"}],
    });
    const dutyFile = file("responsibility.json");
    await put(dutyFile,responsibility.basis);
    const duty = await ok("track","--item",dutyFile);
    expect((await ok("responsibilities")).rows[0].roles[1]).toMatchObject({status:"needs_review",responsible:null});
    await ok("decide","--id","F29","--basis",duty.basisId,"--version",String(duty.version),"--decision","accepted","--by","reviewer","--note","Review named design responsibility.");
    expect((await ok("responsibilities")).rows).toMatchObject([{
      itemId:"F29",zone:{elementId:"local-interface-zone"},standing:"accepted",
      roles:[{role:"supply",status:"unresolved",responsible:null,candidates:[{id:"s"},{id:"c"}]},
        {role:"design",status:"resolved",responsible:{id:"c"}},{role:"install",status:"unresolved"},{role:"verify",status:"unresolved"}],
      deliverables:[{name:"Equipment reactions",state:"missing"}],
    }]);
    expect(await scheduled()).toEqual([]);
  } finally {
    if (path.dirname(dir) === temp && path.basename(dir).startsWith("mutiny-cad-coord-")) await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
