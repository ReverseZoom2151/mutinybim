/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  acceptDrawingCoordinates, asElementId, asRevision, canonicalJson, coordinationElementInput, DEFAULT_SETTINGS, drawingReceiptMatches, drawingSiteAlignment,
  intakeDrawing, planCommit, siteOf, withUpgradePolicy, type Command, type DrawingCoordinateSetup, type ModelState,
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
    m = edit(m, { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 100, y: 40 }, end: { x: 800, y: 40 } }, size: { thicknessMm: 20 } });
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
        async writeNewFile(f, contents) { await writeFile(f, contents, { flag: "wx" }); },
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
    const staged = await intakeDrawing({ source, bytes: bytes(0) }, { async savePinnedDrawing() {} });
    const { id: _oldId, ...receiptFields } = staged;
    const { ref: _oldRef, ...sourceFields } = staged.source;
    const falseFeatures = staged.features.map(({ id: _id, ...feature }) => ({ ...feature, points: [point(0, 1), point(1000, 1)] }));
    const falseBody = { ...receiptFields, source: sourceFields, features: falseFeatures };
    const falseId = `drawing:${createHash("sha256").update(canonicalJson(falseBody)).digest("hex")}`;
    const falseReceipt = { ...falseBody, id: falseId, source: { ...sourceFields, ref: falseId }, features: falseFeatures.map((f) => ({ ...f, id: `${falseId}:${f.localKey}` })) };
    expect(drawingReceiptMatches(falseReceipt)).toBe(true);
    const falseReceiptFile = file("inconsistent-receipt.json"), falseCoordinates = file("inconsistent-setup.json");
    await put(falseReceiptFile, falseReceipt);
    await put(falseCoordinates, acceptDrawingCoordinates(falseReceipt, setup, "reviewer"));
    expect(await run("init", "--model", plain, "--receipt", falseReceiptFile, "--coordinates", falseCoordinates, "--bytes", first.at(-1)!, "--underlay", "before"))
      .toMatchObject({ code: 1, err: expect.stringContaining("does not reproduce the pinned geometry") });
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

    const snapshot = await text(project), sourceBefore = await readFile(first.at(-1)!);
    const proposalFile = file("proposal.json"), proposalPreview = file("proposal.svg"), overlay = file("proposal.dxf");
    const draft = { toleranceMm: 0.1, lines: [{ id: "offset-a8", targetLayer: "FRAMING", startMm: point(0, 40), endMm: point(1000, 40) }] };
    await put(proposalFile, draft);
    const offered = await ok("overlay-preview", "--proposal", proposalFile, "--preview", proposalPreview);
    expect(await text(proposalPreview)).toContain('x1="0" y1="-40"');
    const options = ["--proposal", proposalFile, "--accept", offered.approvalId];
    await put(proposalFile, { ...draft, toleranceMm: 0.2 });
    expect(await run("overlay-export", ...options, "--out", overlay)).toMatchObject({ code: 1, err: expect.stringContaining("reviewed overlay changed") });
    await put(proposalFile, draft);
    expect(await run("overlay-export", ...options, "--out", first.at(-1)!)).toMatchObject({ code: 1 });
    const exported = await ok("overlay-export", ...options, "--out", overlay);
    expect(exported).toMatchObject({ dxfSha256: offered.dxfSha256, layer: "MUTINY-PROPOSED", applied: false });
    const repin = await intakeDrawing({ source, bytes: await readFile(overlay) }, { async savePinnedDrawing() {} });
    expect(repin.features[0]).toMatchObject({ layer: "MUTINY-PROPOSED", points: [point(0, 40), point(1000, 40)] });
    expect(await run("overlay-export", ...options, "--out", overlay)).toMatchObject({ code: 1 });
    const editedReturn = file("edited-return.dxf");
    await writeFile(editedReturn, bytes(41));
    expect(await run("overlay-review", ...options, ...second.slice(0, -1), editedReturn))
      .toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
    expect(await ok("overlay-review", ...options, ...second)).toMatchObject({ rows: [{ id: "offset-a8", status: "matched-in-return" }], applied: false });
    expect(await readFile(first.at(-1)!)).toEqual(sourceBefore);
    expect(await text(project)).toBe(snapshot);

    expect(await ok("source-status")).toMatchObject({ status: "verified", pin: initial.pin, locationKind: "raw" });
    const savedLocation = file("relocated original.dxf");
    const deniedOverlay = file("refused.dxf");
    await rename(first.at(-1)!, savedLocation);
    expect(await ok("source-status")).toMatchObject({ status: "missing", pin: initial.pin });
    expect(await run("overlay-preview", "--proposal", proposalFile)).toMatchObject({ code: 1, err: expect.stringContaining("could not be found") });
    expect(await run("overlay-export", ...options, "--out", deniedOverlay)).toMatchObject({ code: 1, err: expect.stringContaining("could not be found") });
    await expect(readFile(deniedOverlay)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(first.at(-1)!, bytes(1));
    expect(await ok("source-status")).toMatchObject({ status: "different", pin: initial.pin });
    expect(await run("overlay-review", ...options, ...second)).toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
    expect(await run("review", ...second, "--grid-mm", "0.001")).toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
    const decision = ["--by", "Source reviewer", "--note", "Moved the original outside the old folder."];
    const relink = ["--active-pin", initial.pin.receiptId, ...decision];
    expect(await run("source-relink", ...relink, "--bytes", second.at(-1)!)).toMatchObject({ code: 1, err: expect.stringContaining("original drawing bytes") });
    expect(await run("source-relink", "--active-pin", "wrong", ...decision, "--bytes", savedLocation)).toMatchObject({ code: 1, err: expect.stringContaining("exact active DXF pin") });
    const wrongIdentity = file("same-bytes-other-drawing.json");
    const alternate = await intakeDrawing({ source: { ...source, key: "other-sheet" }, bytes: sourceBefore }, { async savePinnedDrawing() {} });
    await put(wrongIdentity, { bytes: sourceBefore.toString("base64"), receipt: alternate, references: [] });
    expect(await run("source-relink", ...relink, "--stored-drawing", wrongIdentity)).toMatchObject({ code: 1, err: expect.stringContaining("different drawing pin") });
    expect(await text(project)).toBe(snapshot);
    expect(await ok("source-relink", ...relink, "--bytes", savedLocation)).toMatchObject({ status: "verified", pin: initial.pin, relink: { by: "Source reviewer" }, applied: false });
    expect((await saved()).model).toEqual(baseline);
    expect(await readFile(savedLocation)).toEqual(sourceBefore);
    expect(await ok("overlay-preview", "--proposal", proposalFile)).toMatchObject({ approvalId: offered.approvalId, dxfSha256: offered.dxfSha256 });
    // Older coordination files had no saved locator. They must be explicitly relinked, not silently trusted.
    const { activeSource: _old, ...withoutLocator } = await saved();
    await put(project, withoutLocator);
    expect(await ok("source-status")).toMatchObject({ status: "unlinked", pin: initial.pin });
    const storedActive = file("verified-reopened-drawing.json");
    await put(storedActive, { bytes: sourceBefore.toString("base64"), receipt: JSON.parse(await text(first[1]!)), references: [] });
    expect(await ok("source-relink", ...relink, "--stored-drawing", storedActive)).toMatchObject({ status: "verified", pin: initial.pin, locationKind: "stored" });
    expect(await ok("overlay-review", ...options, ...second)).toMatchObject({ rows: [{ id: "offset-a8", status: "matched-in-return" }] });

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
    const wrongDigestModel = { ...baseline, revision: asRevision(Number(baseline.revision) + 1), elements: { ...baseline.elements,
      before: { ...storedUnderlay, source: { ...storedUnderlay.source, sourceDigest: `sha256:${"0".repeat(64)}` } } } };
    await writeFile(wrongModel, modelFileText(wrongDigestModel));
    expect(await run("refresh", "--model", wrongModel)).toMatchObject({ code: 1, err: expect.stringContaining("exact active drawing") });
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
    expect(await ok("source-status")).toMatchObject({ status: "verified", pin: landed.pin, locationKind: "raw" });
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
  } finally {
    if (path.dirname(dir) === temp && path.basename(dir).startsWith("mutiny-cad-coord-")) await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
