/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { createApp } from "../src/app";
import { digest, randomToken } from "../src/secrets";
import { type NativeReferenceRequest } from "../src/native-reference";

test("same-host pinned wall references independently admit both copies, keep the old geometry and fail closed on revocation", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-native-reference-test-"));
  const app = createApp({ port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir,
    modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false, scripts: { mode: "off" } },
  { editor: false, mailer: null });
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
    const sourceFile = path.join(dataDir, "models", `${sourceMain}.json`);
    const destinationFile = path.join(dataDir, "models", `${destinationMain}.json`);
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

    // Revoke while an exact source read is in flight, then exercise the normal denied read again.
    const originalRead = app.models.savedNativeReference.bind(app.models);
    const duringRead = jest.spyOn(app.models, "savedNativeReference").mockImplementationOnce(async (selection) => {
      const saved = await originalRead(selection);
      expect(await grant(null)).toBe(true);
      return saved;
    });
    await deny(destinationOwner, { ...req, expectedDigest: exact.digest });
    duringRead.mockRestore();
    await deny(destinationOwner, req);
  } finally {
    sessions.forEach((session) => session.close());
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 60_000);
