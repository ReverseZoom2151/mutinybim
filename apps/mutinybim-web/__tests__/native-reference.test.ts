/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { nativeAttachmentStore } from "../src/native-attachments";

import { payloadDigest } from "@permitzip/bim-kernel";

import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { createLocalWebStorage } from "../src/web-storage";
import { createApp } from "../src/app";
import { digest, randomToken } from "../src/secrets";
import { type NativeReferenceRequest } from "../src/native-reference";
import { type NativeMeshReleaseRequest } from "../src/native-mesh-release";

test("same-host pinned wall references independently admit both copies, keep the old geometry and fail closed on revocation", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-native-reference-test-"));
  const backend = path.join(dataDir, "selected-backend");
  const app = createApp({ port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir,
    modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false, scripts: { mode: "off" } },
  { editor: false, mailer: null,
    storage: ({ config, db }) => createLocalWebStorage({ config: { ...config, dataDir: backend }, db }) });
  const sessions: AgentSession[] = [];
  try {
    await new Promise<void>((ok) => app.server.listen(0, "127.0.0.1", ok));
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing test host address");
    const http = `http://127.0.0.1:${address.port}`, socket = `ws://127.0.0.1:${address.port}/sync`;
    const account = async (id: string) => {
      const row = await app.db.createUser({ id, email: `${id}@example.test`, displayName: id, passwordHash: null });
      const token = randomToken();
      await app.db.createSession(digest(token), row.id, new Date(Date.now() + 60_000), "password");
      return { id: row.id, cookie: `mutinybim_session=${token}` };
    };
    const sourceOwner = await account("source-owner"), destinationOwner = await account("destination-owner");
    const create = async (id: string, ownerId: string) => {
      await app.db.createModel({ id, ownerId, name: id });
      await app.models.create(id, "blank");
    };
    const sourceMain = "source-reference-model", destinationMain = "destination-reference-model";
    await create(sourceMain, sourceOwner.id);
    await create(destinationMain, destinationOwner.id);
    const open = async (who: { readonly id: string; readonly cookie: string }, modelId: string) => {
      const session = await AgentSession.open({ url: socket, token: "local", modelId,
        actor: { id: who.id, kind: "human", name: who.id }, timeoutMs: 4000,
        socketFactory: (url, handles) => {
          const ws = new WebSocket(url, { headers: { cookie: who.cookie, origin: http } });
          ws.on("open", handles.onOpen);
          ws.on("message", (data) => handles.onMessage(data.toString()));
          ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
          ws.on("error", (error) => handles.onClose(error.message));
          return ws;
        } });
      sessions.push(session);
      return session;
    };
    const createCopy = async (root: AgentSession, name: string) => {
      const answer = await root.lineageRequest({ type: "lineage_create", name, role: "private_option" });
      if (answer.type !== "lineage_saved") throw new Error(JSON.stringify(answer));
      return { id: answer.lineage.id, modelId: `${root.model().modelId}~${answer.lineage.id}` };
    };
    const sourceRoot = await open(sourceOwner, sourceMain), destinationRoot = await open(destinationOwner, destinationMain);
    const source = await createCopy(sourceRoot, "Internal working source copy");
    const sibling = await createCopy(sourceRoot, "Unshared sibling copy");
    const destination = await createCopy(destinationRoot, "Internal working destination copy");
    const copy = await open(sourceOwner, source.modelId);
    const save = async (name: string, revision?: number) => {
      const answer = await copy.request({ type: "version_save", name, ...(revision === undefined ? {} : { revision }) });
      if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
      await app.models.saveNow(sourceMain);
      return { versionId: answer.version.versionId, revision: answer.version.revision };
    };
    const ancestorPin = await save("Invalid inherited parent pin", copy.revision());
    expect(await copy.edit({ type: "batch_edits", commands: [
      { type: "create_element", kind: "wall", elementId: "reviewed-wall", levelId: "level-1", baseOffsetMm: 25,
        placement: { kind: "line", start: { x: 1000, y: 2000 }, end: { x: 4000, y: 2000 } }, size: { thicknessMm: 200, heightMm: 2700 } },
      { type: "record_determination", determinationId: "internal-note", subject: { kind: "element", id: "reviewed-wall" },
        key: "place.review", value: "seen", reasoning: "not a reference field", privateNote: "private-source-marker",
        confidence: "medium", decidedBy: "Source reviewer" },
      { type: "create_element", kind: "wall", elementId: "unselected-wall", levelId: "level-1",
        placement: { kind: "line", start: { x: -7000, y: 2000 }, end: { x: -3000, y: 2000 } }, size: { thicknessMm: 200, heightMm: 2700 } },
    ] }, { idempotencyKey: "create-walls-and-note" })).toMatchObject({ status: "saved" });
    const pin = await save("Exact selected reference", copy.revision());
    const req: NativeReferenceRequest = { destinationModelId: destination.modelId, sourceModelId: source.modelId, ...pin,
      elementIds: ["reviewed-wall", "internal-note"] };

    const post = (who: { readonly cookie: string }, body: NativeReferenceRequest) => fetch(`${http}/api/hosted/native-reference`, {
      method: "POST", headers: { origin: http, cookie: who.cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const deny = async (who: { readonly cookie: string }, body: NativeReferenceRequest) => {
      const response = await post(who, body);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ state: "unavailable" });
    };
    await deny(destinationOwner, req); // Can only read the destination.
    await deny(sourceOwner, req); // Can only read the source.
    expect(await app.db.share({ modelId: sourceMain, userId: destinationOwner.id, role: "view", invitedBy: sourceOwner.id })).toBe(true);
    await deny(destinationOwner, req); // The source root is still not its named-only copy.
    const grant = (capability: "read" | null) => app.models.changeCopyShare(sourceMain,
      { copyId: source.id, creatorId: sourceOwner.id, userId: destinationOwner.id, capability });
    expect(await grant("read")).toBe(true);

    const attach = (body: unknown, who = destinationOwner) => fetch(`${http}/api/hosted/native-attachments`, {
      method: "POST", headers: { origin: http, cookie: who.cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const selection = { ...req, elementIds: ["reviewed-wall"] };
    const approved = await (await post(destinationOwner, selection)).json();
    const approvedPin = { action: "attach", selection: { ...selection, expectedDigest: approved.digest } };
    expect((await attach({ action: "attach", selection })).status).toBe(400);
    expect((await attach(approvedPin, sourceOwner)).status).toBe(404);
    const savedPin = await (await attach(approvedPin)).json();
    expect(savedPin.attachmentId).toMatch(/^sha256:/);
    const backendPins = nativeAttachmentStore(diskObjectStore(path.join(backend, "native-reference-pins")));
    expect(await backendPins.load(destination.modelId, savedPin.attachmentId)).toMatchObject({ destinationModelId: destination.modelId });
    await expect(readFile(path.join(dataDir, "native-reference-pins", "pins", savedPin.attachmentId.replace(":", "-") + ".json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect(await (await attach(approvedPin)).json()).toEqual(savedPin);
    const lookup = { action: "reopen", destinationModelId: destination.modelId, attachmentId: savedPin.attachmentId };
    expect((await attach({ ...lookup, destinationModelId: destinationMain })).status).toBe(404);
    expect((await attach({ ...lookup, sourceModelId: sibling.modelId })).status).toBe(400);
    expect(await (await attach(lookup)).json()).toEqual(savedPin);
    await app.db.share({ modelId: destinationMain, userId: sourceOwner.id, role: "view", invitedBy: destinationOwner.id });
    await app.models.changeCopyShare(destinationMain, { copyId: destination.id, creatorId: destinationOwner.id,
      userId: sourceOwner.id, capability: "read" });
    expect(await (await attach(lookup, sourceOwner)).json()).toEqual(savedPin);
    expect((await attach(approvedPin, sourceOwner)).status).toBe(404);
    await app.models.changeCopyShare(destinationMain, { copyId: destination.id, creatorId: destinationOwner.id,
      userId: sourceOwner.id, capability: null });
    expect((await attach(lookup, sourceOwner)).status).toBe(404);

    const now = await post(destinationOwner, req);
    expect(now.status).toBe(200);
    expect(now.headers.get("cache-control")).toBe("no-store");
    const exact = await now.json();
    expect(exact).toMatchObject({ state: "pinned_current", revision: pin.revision, sourceHeadRevision: pin.revision,
      digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/), walls: [
        { id: "reviewed-wall", state: "included", geometry: "wall_axis", fromMm: { x: 1000, y: 2000, z: 25 },
          toMm: { x: 4000, y: 2000, z: 25 }, heightMm: 2700, thicknessMm: 200 },
        { id: "internal-note", state: "unavailable" },
      ] });
    expect(JSON.stringify(exact)).not.toMatch(/private-source-marker|note field|unselected-wall|Internal working source copy/);
    await deny(destinationOwner, { ...req, ...ancestorPin });
    await deny(destinationOwner, { ...req, sourceModelId: sibling.modelId });
    const stale = await post(destinationOwner, { ...req, expectedDigest: "sha256:" + "0".repeat(64) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ state: "reference_changed" });

    expect(await copy.edit({ type: "move_elements", ids: ["reviewed-wall"], delta: { x: 1100, y: 0 } },
      { idempotencyKey: "later-live-wall-move" })).toMatchObject({ status: "saved" });
    const sourceFile = path.join(backend, "models", `${sourceMain}.json`);
    const destinationFile = path.join(backend, "models", `${destinationMain}.json`);
    const before = await Promise.all([readFile(sourceFile), readFile(destinationFile)]);
    const after = await post(destinationOwner, { ...req, expectedDigest: exact.digest });
    expect(await after.json()).toMatchObject({ state: "newer_saved_head", revision: pin.revision, sourceHeadRevision: pin.revision + 1,
      digest: exact.digest, walls: exact.walls });
    expect(await Promise.all([readFile(sourceFile), readFile(destinationFile)])).toEqual(before);

    // A user may deliberately choose another named source version, but cannot reuse the old frame digest.
    const newPin = await save("Explicit new saved version");
    expect((await post(destinationOwner, { ...req, ...newPin, expectedDigest: exact.digest })).status).toBe(409);
    expect(await (await post(destinationOwner, { ...req, ...newPin })).json()).toMatchObject({
      state: "pinned_current", revision: newPin.revision, walls: [
        { id: "reviewed-wall", fromMm: { x: 2100, y: 2000, z: 25 }, toMm: { x: 5100, y: 2000, z: 25 } },
        { id: "internal-note", state: "unavailable" },
      ],
    });


    const next = await (await post(destinationOwner, { ...selection, ...newPin })).json();
    const repin = { ...lookup, action: "repin", ...newPin, expectedDigest: next.digest };
    expect((await attach({ ...repin, expectedDigest: approved.digest })).status).toBe(409);
    expect((await attach(repin, sourceOwner)).status).toBe(404);
    const refreshed = await (await attach(repin)).json();
    expect(refreshed).toMatchObject({ digest: next.digest, walls: next.walls, revision: newPin.revision });
    expect(refreshed.attachmentId).not.toEqual(savedPin.attachmentId);
    expect(await (await attach(lookup)).json()).toMatchObject({ digest: approved.digest, walls: approved.walls, state: "newer_saved_head" });

    // A grant sufficient to read both sources is not a right to release their mesh.
    const registration = { coordinateSetupId: "confirmed-grid", translationMm: [10000, 5000, 3500] as [number, number, number], rotationDeg: 90 };
    const sameOwnerMain = "private-mesh-output-model";
    await create(sameOwnerMain, sourceOwner.id);
    const output = await open(sourceOwner, sameOwnerMain);
    expect(await output.edit({ type: "create_element", kind: "wall", elementId: "output-wall", levelId: "level-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 2000, y: 0 } }, size: { thicknessMm: 100, heightMm: 2400 } },
    { idempotencyKey: "create-output-wall" })).toMatchObject({ status: "saved" });
    const named = await output.request({ type: "version_save", name: "Exact output basis" });
    if (named.type !== "version_saved") throw new Error(JSON.stringify(named));
    await app.models.saveNow(sameOwnerMain);
    const meshRequest: NativeMeshReleaseRequest = {
      destination: { sourceModelId: sameOwnerMain, versionId: named.version.versionId, revision: named.version.revision, elementIds: ["output-wall"] },
      linked: { sourceModelId: source.modelId, ...pin, elementIds: ["reviewed-wall"] }, registration, reviewedOn: "2026-12-10",
    };
    const postMesh = (who: { readonly cookie: string }, body: NativeMeshReleaseRequest) => fetch(`${http}/api/hosted/native-mesh-release`, {
      method: "POST", headers: { origin: http, cookie: who.cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const admissionRead = jest.spyOn(app.models, "savedNativeMeshSource");
    const notReleased = await postMesh(destinationOwner, { ...meshRequest,
      destination: { ...meshRequest.destination, sourceModelId: destination.modelId } });
    expect(notReleased.status).toBe(404);
    expect(await notReleased.json()).toEqual({ state: "unavailable" });
    expect(admissionRead).not.toHaveBeenCalled();
    admissionRead.mockRestore();
    const outputFile = path.join(backend, "models", `${sameOwnerMain}.json`);
    const meshBefore = await Promise.all([readFile(sourceFile), readFile(outputFile)]);
    const previewMesh = await postMesh(sourceOwner, meshRequest);
    expect(previewMesh.status).toBe(200);
    const mesh = await previewMesh.json();
    expect(mesh).toMatchObject({ linkedRevision: pin.revision, walls: 2, boundsMm: { max: [8100, 9000, 6225] },
      digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
    const download = await postMesh(sourceOwner, { ...meshRequest, expectedDigest: mesh.digest });
    expect(download.headers.get("cache-control")).toBe("no-store");
    expect(download.headers.get("content-type")).toBe("model/gltf-binary");
    const glb = Buffer.from(await download.arrayBuffer());
    expect(glb.subarray(0, 4).toString()).toBe("glTF");
    expect(payloadDigest(glb)).toBe(mesh.meshDigest);
    const contents = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
    expect(contents.meshes).toHaveLength(2);
    const glbBounds = (meshIndex: number) => {
      const positions = contents.accessors[contents.meshes[meshIndex].primitives[0].attributes.POSITION];
      const jsonLength = glb.readUInt32LE(12);
      const start = 28 + jsonLength + contents.bufferViews[positions.bufferView].byteOffset;
      const coords = Array.from({ length: positions.count }, (_, i) => [0, 1, 2].map((axis) => glb.readFloatLE(start + i * 12 + axis * 4)));
      return [0, 1, 2].map((axis) => [Math.min(...coords.map((point) => point[axis]!)), Math.max(...coords.map((point) => point[axis]!))]);
    };
    expect(glbBounds(0)).toEqual([[0, 2], [0, expect.closeTo(2.4)], [expect.closeTo(-0.05), expect.closeTo(0.05)]]);
    expect(glbBounds(1)).toEqual([[expect.closeTo(7.9), expect.closeTo(8.1)], [expect.closeTo(3.525), expect.closeTo(6.225)], [-9, -6]]);
    expect(glb.toString()).not.toMatch(/unselected-wall|private-source-marker|Internal working source copy/);
    expect((await postMesh(sourceOwner, { ...meshRequest, linked: { ...meshRequest.linked, ...newPin }, expectedDigest: mesh.digest })).status).toBe(409);
    expect((await postMesh(sourceOwner, { ...meshRequest, linked: { ...meshRequest.linked, elementIds: ["internal-note"] } })).status).toBe(404);
    expect((await postMesh(sourceOwner, { ...meshRequest, linked: { ...meshRequest.linked, sourceModelId: sibling.modelId } })).status).toBe(404);
    const outputSelection = { ...selection, destinationModelId: sameOwnerMain };
    const accepted = await (await post(sourceOwner, outputSelection)).json();
    const attached = await (await attach({ action: "attach", selection: { ...outputSelection, expectedDigest: accepted.digest } }, sourceOwner)).json();
    expect(attached.attachmentId).toMatch(/^sha256:/);
    const bound = { ...meshRequest, attachmentId: attached.attachmentId };
    expect((await postMesh(sourceOwner, { ...bound, attachmentId: savedPin.attachmentId })).status).toBe(404);
    expect((await postMesh(sourceOwner, { ...bound, linked: { ...bound.linked, ...newPin } })).status).toBe(404);
    expect((await postMesh(sourceOwner, { ...bound, expectedDigest: mesh.digest })).status).toBe(409);
    for (const format of ["glb", "obj", "stl"] as const) {
      const current = { ...bound, format };
      const receipt = await (await postMesh(sourceOwner, current)).json();
      expect(receipt).toMatchObject({ encoding: format, attachmentId: attached.attachmentId, walls: 2,
        unit: format === "stl" ? "mm" : "m", upAxis: format === "stl" ? "z" : "y" });
      const file = await postMesh(sourceOwner, { ...current, expectedDigest: receipt.digest });
      expect(file.status).toBe(200);
      expect(file.headers.get("content-disposition")).toContain("walls." + format);
      const data = Buffer.from(await file.arrayBuffer());
      expect(payloadDigest(data)).toBe(receipt.meshDigest);
      expect(data.toString()).not.toMatch(/unselected-wall|private-source-marker|Internal working source copy/);
      if (format === "glb") expect(data.equals(glb)).toBe(true);
      else if (format === "obj") {
        const points = data.toString().split("\n").filter(l => l.startsWith("v ")).map(l => l.split(/\s+/).slice(1).map(Number));
        expect(Math.max(...points.map(p => p[0]!))).toBeCloseTo(8.1);
        expect(Math.max(...points.map(p => p[1]!))).toBeCloseTo(6.225);
        expect(Math.min(...points.map(p => p[2]!))).toBeCloseTo(-9);
      } else {
        const triangles = data.readUInt32LE(80);
        expect(data.length).toBe(84 + triangles * 50);
        const vertices = Array.from({ length: triangles }, (_, i) => [0, 1, 2].map(j => 96 + 50 * i + 12 * j)).flat();
        expect([0, 4, 8].map(axis => Math.max(...vertices.map(offset => data.readFloatLE(offset + axis))))).toEqual([8100, 9000, 6225]);
      }
      expect((await postMesh(sourceOwner, { ...current, format: format === "obj" ? "stl" : "obj", expectedDigest: receipt.digest })).status).toBe(409);
    }
    const savedRead = app.models.savedNativeMeshSource.bind(app.models);
    const failAdmission = app.db.accessTo.bind(app.db);
    let returningSavedSource = false;
    const scopeChange = jest.spyOn(app.db, "accessTo").mockImplementation(async (userId, modelId) =>
      returningSavedSource && modelId === sourceMain ? null : failAdmission(userId, modelId));
    const revokeAfterRead = jest.spyOn(app.models, "savedNativeMeshSource").mockImplementation(async (selection) => {
      const saved = await savedRead(selection);
      if (selection.sourceModelId === source.modelId) returningSavedSource = true;
      return saved;
    });
    const refusedDownload = await postMesh(sourceOwner, { ...meshRequest, expectedDigest: mesh.digest });
    expect(refusedDownload.status).toBe(404);
    expect(await refusedDownload.json()).toEqual({ state: "unavailable" });
    revokeAfterRead.mockRestore();
    scopeChange.mockRestore();
    expect(await Promise.all([readFile(sourceFile), readFile(outputFile)])).toEqual(meshBefore);


    // Revoke while an exact source read is in flight, then exercise the normal denied read again.
    const originalRead = app.models.savedNativeReference.bind(app.models);
    const duringRead = jest.spyOn(app.models, "savedNativeReference").mockImplementationOnce(async (selection) => {
      const saved = await originalRead(selection);
      expect(await grant(null)).toBe(true);
      return saved;
    });
    await deny(destinationOwner, { ...req, expectedDigest: exact.digest });
    duringRead.mockRestore();
    expect((await attach(lookup)).status).toBe(404);
    expect((await attach(repin)).status).toBe(404);
    await deny(destinationOwner, req);
  } finally {
    sessions.forEach((session) => session.close());
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 60_000);

test("pins survive a fresh store and cannot be relabelled, rewritten or silently repaired", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mutiny-native-pin-test-"));
  try {
    const backend = diskObjectStore(root);
    const pin = { sourceModelId: "source-123", destinationModelId: "target-123", versionId: "v1",
      revision: 1, elementIds: ["wall"], expectedDigest: "sha256:" + "1".repeat(64) };
    const id = await nativeAttachmentStore(backend).save(pin);
    if (!id) throw new Error("Missing attachment");
    const fresh = nativeAttachmentStore(diskObjectStore(root));
    expect(await fresh.load(pin.destinationModelId, id)).toEqual(pin);
    expect(await fresh.load("target-456", id)).toBeNull();
    const key = `pins/${id.replace(":", "-")}.json`;
    const bytes = await backend.getBytes(key);
    expect(bytes.ok && new TextDecoder().decode(bytes.value!)).not.toMatch(/walls|heightMm|history|privateNote/);
    expect((await backend.put(key, new TextEncoder().encode("{}"))).ok).toBe(true);
    expect(await fresh.load(pin.destinationModelId, id)).toBeNull();
    expect(await fresh.save(pin)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
