/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { AgentSession } from "@permitzip/bim-sync";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { asRevision, canonicalJson, DEFAULT_SETTINGS, payloadDigest } from "@permitzip/bim-kernel";
import { createApp } from "../src/app";
import { createLocalWebStorage } from "../src/web-storage";
import { workbookRegistry, XLSX_TYPE, type WorkbookCitation } from "../src/workbook-evidence";

const workbook = () => readFile(path.resolve(__dirname, "../../../packages/bim-script/examples/fixtures/g19-synthetic-clearances.xlsx"));
const allowed = async () => true;

it("binds the admitted original to the exact copy and row, then checks again before release", async () => {
  const store = memoryObjectStore();
  const registry = workbookRegistry(store);
  const bytes = await workbook();
  const citation: WorkbookCitation = {
    scope: "sample~private", recordId: "source", index: 1,
    row: { assetRef: "identical.xlsx", digest: payloadDigest(bytes), reading: "direct", supports: "test", where: "Clearances!B2",
      locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } },
  };
  await registry.register(citation, bytes, allowed);
  expect(await registry.open(citation, allowed)).toEqual({ B2: { kind: "number", raw: "950" } });
  for (const scope of ["sample", "sample~other", "neighbor~private"]) {
    await expect(registry.open({ ...citation, scope }, allowed)).rejects.toThrow(/unavailable/);
  }
  await expect(registry.open({ ...citation, row: { ...citation.row, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } } }, allowed)).rejects.toThrow(/unavailable/);
  await expect(registry.open({ ...citation, row: { ...citation.row, reading: "ocr_pending" } }, allowed)).rejects.toThrow(/directly/);
  await expect(registry.register(citation, bytes.subarray(5), allowed)).rejects.toThrow(/does not match/);
  let count = 0;
  await expect(registry.open(citation, async () => ++count < 4)).rejects.toThrow(/Access/);
  count = 0;
  const second = { ...citation, index: 2 };
  await expect(registry.register(second, bytes, async () => ++count < 3)).rejects.toThrow(/Access/);
  await expect(registry.open(second, allowed)).rejects.toThrow(/unavailable/);
  const empty = async () => ({ modelId: citation.scope, revision: asRevision(4), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const neighbor = { ...citation, scope: "sample~Private" };
  await registry.register(neighbor, bytes, allowed);
  await Promise.all([registry.register(second, bytes, allowed), registry.register(second, bytes, allowed)]);
  const list = await registry.list(citation.scope, empty);
  expect(list).toHaveLength(2);
  expect(JSON.stringify(list)).not.toContain("identical.xlsx");
  const item = list[0]!.registration;
  const revoked = () => { let calls = 0; return async () => ++calls === 1 ? await empty() : null; };
  await expect(registry.list(citation.scope, revoked())).rejects.toThrow(/Access/);
  await expect(registry.removeInactive(citation.scope, item, revoked())).rejects.toThrow(/Access/);
  await expect(registry.removeInactive(neighbor.scope, item, empty)).rejects.toThrow(/No matching/);
  expect(store.size).toBe(3);
  await registry.removeInactive(citation.scope, item, empty);
  expect(store.size).toBe(2);
  expect(await registry.open(neighbor, allowed)).toHaveProperty("B2");
  await registry.register(citation, bytes, allowed);
  await registry.register(second, bytes, allowed);
  await expect(registry.removeInactive(citation.scope, item, empty)).rejects.toThrow(/No matching/);
  expect(store.size).toBe(3);

  // The old layout cannot prove which scope a file belongs to without the cited row.
  const legacy = { ...citation, scope: "sample" };
  const id = createHash("sha384").update(canonicalJson(legacy)).digest("hex");
  const header = JSON.stringify({ id, digest: legacy.row.digest, size: bytes.length, type: XLSX_TYPE });
  await store.put("models/sample/" + id + ".source", Buffer.concat([Buffer.from(header + "\n"), bytes]));
  expect(await registry.list(legacy.scope, empty)).toEqual([]);
  expect(await registry.open(legacy, allowed)).toHaveProperty("B2");
  await registry.remove(legacy, allowed);
  await expect(registry.open(legacy, allowed)).rejects.toThrow(/unavailable/);
  const sibling = { ...citation, scope: "sample-other~private" };
  await registry.register(sibling, bytes, allowed);
  await registry.removeModel("sample");
  expect(store.size).toBe(1);
  expect(await registry.open(sibling, allowed)).toHaveProperty("B2");
  await expect(registry.open(citation, allowed)).rejects.toThrow(/unavailable/);
});

it.each(["local", "injected"])("checks Main and private copy permissions for registration, removal and each cell on %s storage", async kind => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "workbook-host-"));
  const modelRoot = kind === "local" ? dataDir : path.join(dataDir, "backend");
  const config = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir, modelLimit: 5, signupOpen: true,
    providers: [], quote: null, secure: false };
  const events: string[] = [];
  const objects = memoryObjectStore();
  const registry = workbookRegistry(objects);
  const puts = jest.spyOn(objects, "put");
  const app = kind === "local" ? createApp(config, { editor: false }) : createApp(config, {
    editor: false,
    storage: context => {
      const storage = createLocalWebStorage({ ...context, config: { ...context.config, dataDir: modelRoot } });
      return { ...storage, workbooks: registry,
        beginShutdown: async () => { events.push("begin"); await storage.beginShutdown?.(); },
        close: async () => { events.push("close"); await storage.close(); },
      };
    },
  });
  await app.listen();
  const base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
  const bytes = await workbook();
  const id = "exact-sources";
  async function signup(name: string) {
    const email = name + "@example.test";
    const response = await fetch(base + "/signup", { method: "POST", redirect: "manual", headers: { origin: base },
      body: new URLSearchParams({ name, email, password: "fixture-workbook-only" }) });
    const cookie = response.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
    const user = await app.db.userByEmail(email);
    if (!cookie || !user) throw new Error("Missing test session " + response.status);
    return { cookie, user };
  }
  try {
    const owner = await signup("owner");
    const reader = await signup("reader");
    await app.db.createModel({ id, ownerId: owner.user.id, name: "Synthetic evidence" });
    await app.models.create(id, "sample");
    expect(await app.db.share({ modelId: id, userId: reader.user.id, role: "view", invitedBy: owner.user.id })).toBe(true);
    const head = await app.models.head(id);
    const url = base + "/models/" + id + "/workbooks?record=det-g019-clearance";
    const request = async (action: string, index: number, cookie = owner.cookie, branch = "", revision: number = head.revision, file = bytes) => {
      const body = new FormData();
      if (action === "register") body.set("workbook", new Blob([new Uint8Array(file)], { type: XLSX_TYPE }), "sample.xlsx");
      return fetch(url + `&index=${index}&revision=${revision}&action=${action}` + (branch ? "&branch=" + branch : ""), {
        method: "POST", redirect: "manual", headers: { cookie, origin: base }, body,
      });
    };
    const page = await fetch(url, { headers: { cookie: reader.cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain("Register workbook");
    expect((await request("register", 1, reader.cookie)).status).toBe(403);
    expect((await request("register", 0)).status).toBe(409);
    expect((await request("register", 1)).status).toBe(200);
    expect((await request("open", 1, reader.cookie, "", head.revision + 1)).status).toBe(409);
    expect((await request("open", 1, reader.cookie, "private&branch=other")).status).toBe(400);
    expect((await request("open", 2)).status).toBe(409);
    expect((await request("register", 2)).status).toBe(200);
    expect((await request("register", 1, owner.cookie, "", head.revision, bytes.subarray(10))).status).toBe(409);
    for (const [index, cell, other, raw] of [[1, "B2", "B3", "950"], [2, "B3", "B2", "900"]] as const) {
      const response = await request("open", index, reader.cookie);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const content = await response.text();
      expect(content).toContain(cell + " · " + raw + " (number)");
      expect(content).not.toContain("<p>" + other + " · ");
    }
    const inventory = base + "/models/" + id + "/workbooks?inventory=1";
    const list = (cookie = owner.cookie, branch = "") => fetch(inventory + (branch ? "&branch=" + branch : ""), { headers: { cookie } });
    const remove = (registration: string, revision: number, cookie = owner.cookie, branch = "") =>
      fetch(inventory + "&action=remove-inactive&revision=" + revision + (branch ? "&branch=" + branch : ""), {
        method: "POST", headers: { cookie, origin: base }, body: new URLSearchParams({ registration }),
      });
    expect((await list(reader.cookie)).status).toBe(403);
    const active = await list();
    expect(active.headers.get("cache-control")).toContain("no-store");
    const html = await active.text();
    expect(html).toContain("Clearances!B2");
    expect(html).not.toContain("Remove inactive registration");
    // Simulate two saved revisions before the model is opened on the live sync server.
    const fixture = path.join(modelRoot, "models", id + ".json");
    const changed = JSON.parse(JSON.stringify(head));
    changed.revision++;
    const record = changed.elements["det-g019-clearance"];
    record.determination.inputs[1].value = 901;
    await writeFile(fixture, JSON.stringify(changed));
    expect((await request("open", 1, reader.cookie, "", changed.revision)).status).toBe(409);
    expect((await request("open", 2, reader.cookie, "", changed.revision)).status).toBe(200);
    const stale = await (await list()).text();
    const token = stale.match(/name="registration" value="([a-f0-9]{32})"/)?.[1];
    if (!token) throw new Error("Missing inactive registration");
    expect(stale).not.toContain("Clearances!B2");
    expect(stale).toContain("Clearances!B3");
    expect((await remove(token, head.revision)).status).toBe(409);
    expect((await remove(token, changed.revision, reader.cookie)).status).toBe(403);
    // A manager who already loaded the form loses removal rights on transfer, even with edit retained.
    await app.db.transfers.offer("handoff", id, owner.user.id, reader.user.id, "edit");
    expect(await app.db.transfers.respond("handoff", reader.user.id, "accept", 5)).toMatchObject({ state: "accepted" });
    expect((await list(owner.cookie)).status).toBe(403);
    expect((await remove(token, changed.revision, owner.cookie)).status).toBe(403);
    expect(await (await list(reader.cookie)).text()).toContain(token);
    await app.db.transfers.offer("return", id, reader.user.id, owner.user.id, "view");
    expect(await app.db.transfers.respond("return", owner.user.id, "accept", 5)).toMatchObject({ state: "accepted" });
    await writeFile(fixture, JSON.stringify(head));
    expect((await remove(token, head.revision)).status).toBe(409);
    changed.revision++;
    record.deleted = true;
    await writeFile(fixture, JSON.stringify(changed));
    expect((await request("open", 1, owner.cookie, "", changed.revision)).status).toBe(404);
    const deleted = await (await list()).text();
    expect(deleted.match(/Remove inactive registration/g)).toHaveLength(2);
    expect(deleted).not.toContain("Clearances!");
    expect((await remove(token, changed.revision)).status).toBe(200);
    expect((await remove(token, changed.revision)).status).toBe(409);
    await writeFile(fixture, JSON.stringify(head));
    expect((await request("open", 1)).status).toBe(409);
    expect((await request("open", 2)).status).toBe(200);
    expect((await request("register", 1)).status).toBe(200);
    const main = await AgentSession.open({
      url: base.replace(/^http/, "ws") + "/sync", token: "local", modelId: id,
      actor: { id: owner.user.id, kind: "human", name: owner.user.display_name }, timeoutMs: 12000,
      socketFactory: (target, handles) => {
        const ws = new WebSocket(target, { headers: { cookie: owner.cookie } });
        ws.on("open", handles.onOpen);
        ws.on("message", (data) => handles.onMessage(data.toString()));
        ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
        ws.on("error", (error) => handles.onClose(error.message));
        return ws;
      },
    });
    try {
      const result = await main.lineageRequest({ type: "lineage_create", name: "Private", role: "private_option" });
      if (result.type !== "lineage_saved") throw new Error(JSON.stringify(result));
      const branch = result.lineage.id;
      const copy = await app.models.headFor(id, id + "~" + branch);
      if (!copy) throw new Error("Missing copy");
      expect((await request("open", 1, owner.cookie, branch, copy.revision)).status).toBe(409);
      expect((await request("register", 1, owner.cookie, branch, copy.revision)).status).toBe(200);
      expect((await request("open", 1, owner.cookie, branch, copy.revision)).status).toBe(200);
      expect((await request("open", 1, reader.cookie, branch, copy.revision)).status).toBe(404);
      expect((await list(reader.cookie, branch)).status).toBe(404);
      const copied = await (await list(owner.cookie, branch)).text();
      expect(copied).toContain("Clearances!B2");
      expect(copied).not.toContain("Clearances!B3");
      expect((await remove(token, copy.revision, owner.cookie, branch)).status).toBe(409);
    } finally { main.close(); }
    expect((await request("remove", 1, reader.cookie)).status).toBe(403);
    expect((await request("remove", 1)).status).toBe(200);
    expect((await request("open", 1)).status).toBe(409);
    if (kind === "injected") {
      expect(puts.mock.calls.some(([key]) => key.startsWith("models/" + id + "/main/"))).toBe(true);
      expect(puts.mock.calls.some(([key]) => key.startsWith("models/" + id + "/copy-"))).toBe(true);
      expect(await readdir(dataDir)).not.toContain("workbook-sources");
      expect(await readdir(modelRoot)).not.toContain("workbook-sources");
      expect(objects.size).toBe(2); // Main B3 and the private copy's B2.
      const wrongHead = jest.spyOn(app.models, "headFor").mockResolvedValueOnce({ ...head, modelId: "another-model" });
      try {
        expect((await request("open", 2)).status).toBe(404);
      } finally { wrongHead.mockRestore(); }
      // Revoke the grant after the backend has read bytes but before the app releases cells.
      const get = objects.getBytes.bind(objects);
      jest.spyOn(objects, "getBytes").mockImplementationOnce(async (...args) => {
        const result = await get(...args);
        expect(await app.db.unshare(id, reader.user.id, owner.user.id)).toBe(true);
        return result;
      });
      const stale = await request("open", 2, reader.cookie);
      expect(stale.status).toBe(409);
      expect(await stale.text()).not.toContain("B3 · 900");
    } else {
      expect(await app.db.unshare(id, reader.user.id, owner.user.id)).toBe(true);
    }
    expect((await list(reader.cookie)).status).toBe(404);
    expect((await request("open", 2, reader.cookie)).status).toBe(404);
    expect((await request("open", 2)).status).toBe(200);
    expect((await app.models.head(id)).revision).toBe(head.revision);
    if (kind === "injected") {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const open = registry.open.bind(registry);
      jest.spyOn(registry, "open").mockImplementationOnce(async (...args) => {
        entered.resolve();
        await release.promise;
        const cells = await open(...args);
        events.push("read");
        return cells;
      });
      const pending = request("open", 2).catch(() => null);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Workbook read was not admitted"); })]);
      const disconnected = new Promise<void>(resolve => app.server.once("close", resolve));
      const done = app.close();
      try {
        await disconnected;
        expect(events).toEqual(["begin"]);
      } finally { release.resolve(); }
      await Promise.all([pending, done, app.close()]);
      expect(events).toEqual(["begin", "read", "close"]);
    }
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 120_000);
