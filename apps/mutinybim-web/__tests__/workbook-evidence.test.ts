/** @jest-environment node */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { AgentSession } from "@permitzip/bim-sync";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { payloadDigest } from "@permitzip/bim-kernel";
import { createApp } from "../src/app";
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
  await expect(registry.open(citation, async () => ++count < 3)).rejects.toThrow(/Access/);
  count = 0;
  const second = { ...citation, index: 2 };
  await expect(registry.register(second, bytes, async () => ++count < 3)).rejects.toThrow(/Access/);
  await expect(registry.open(second, allowed)).rejects.toThrow(/unavailable/);
  await registry.removeModel("sample");
  await expect(registry.open(citation, allowed)).rejects.toThrow(/unavailable/);
});

it("checks actual Main and private copy permissions for registration, removal and each cell", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "workbook-host-"));
  const app = createApp({ port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false }, { editor: false });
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
    } finally { main.close(); }
    expect((await request("remove", 1, reader.cookie)).status).toBe(403);
    expect((await request("remove", 1)).status).toBe(200);
    expect((await request("open", 1)).status).toBe(409);
    expect(await app.db.unshare(id, reader.user.id, owner.user.id)).toBe(true);
    expect((await request("open", 2, reader.cookie)).status).toBe(404);
    expect((await request("open", 2)).status).toBe(200);
    expect((await app.models.head(id)).revision).toBe(head.revision);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 120_000);
