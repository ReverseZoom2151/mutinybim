/** @jest-environment node */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { canonicalJson, verticalPrism, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { exportIfc, readIfcSource } from "@permitzip/bim-ifc";
import { hostModel, IfcText } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { ImportService, InMemoryImportRuns, type ImportLandDeps } from "../import";
import { fetchAndRead } from "../import/convert";

const person: Actor = { id: "fixture-owner", name: "Proposal author", kind: "human" };
const fixtureModel = (): ModelState => ({ ...hostModel(), modelId: "site-1" });

function wallFile(): Buffer {
  const b = IfcText.start("mm");
  b.storey("Level 1", 0);
  const solid = b.body([b.extrude(b.rect(6000, 200, [3000, 0]), 3000)]);
  b.product("Level 1", "IFCWALL", "Reference wall", [0, 0, 150], solid, ".STANDARD.");
  b.product("Level 1", "IFCWALL", "Other wall", [0, 4000, 0], solid, ".STANDARD.");
  return Buffer.from(b.text());
}

function slabFile(variant: "slab" | "duplicated" | "too-high"): Buffer {
  const b = IfcText.start("mm");
  b.storey("Level 1", 0);
  const solid = b.body([b.extrude(b.polygon([[0, 0], [6000, 0], [6000, 4000], [0, 4000]]), 100)]);
  const raised = b.product("Level 1", "IFCSLAB", "Reference slab", [0, 0, variant === "too-high" ? 1200 : 300], solid, ".FLOOR.");
  const companion = b.product("Level 1", "IFCSLAB", "Other slab", [0, 5000, -100], variant === "duplicated" ? null : solid, ".FLOOR.");
  const text = b.text();
  if (variant !== "duplicated") return Buffer.from(text);
  const guid = (id: number) => new RegExp(`#${id}=IFCSLAB[(]'([^']+)'`);
  const originalId = guid(raised).exec(text)?.[1];
  if (!originalId || !guid(companion).test(text)) throw new Error("Missing synthetic product ID");
  return Buffer.from(text.replace(guid(companion), `#${companion}=IFCSLAB('${originalId}'`));
}

async function fixture(kind: "wall" | "slab" | "duplicated" | "too-high" = "wall") {
  const file = kind === "wall" ? wallFile() : slabFile(kind);
  const sha256 = createHash("sha256").update(file).digest("hex");
  let host = await InMemoryBranchHost.start(fixtureModel());
  const runs = new InMemoryImportRuns();
  let permitted = true, racing = false, sourceReads = 0;
  let authority: ImportService;
  let base = "";
  const landDeps = (): ImportLandDeps => ({
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id, "fixture")),
    openBranch: async (id) => {
      const branch = await host.open(id);
      if (!branch) throw new Error("Missing test branch");
      const seq = branch.sequencer;
      return {
        head: () => seq.head(),
        upgradePolicy: () => seq.upgradePolicy(),
        async submit(request, server) {
          if (racing && request.command.type === "set_element_placement") {
            racing = false;
            const interleaved = await seq.submit({
              idempotencyKey: "fixture-interleaved-level", clientSessionId: "fixture-other",
              actor: { ...person, id: "fixture-reader", name: "Other reviewer" }, baseRevision: request.baseRevision,
              command: { type: "create_level", levelId: "new-level", name: "Independent extra level", elevationMm: 7100 },
            });
            if (interleaved.status !== "committed") throw new Error("Could not interleave unrelated edit");
          }
          return seq.submit(request, server);
        },
      };
    },
  });
  const startAuthority = () => new ImportService({
    runs,
    verify: async (token) => [person.id, "fixture-reader"].includes(token) ? { userId: token } : null,
    canRead: async () => true,
    canRepairBranch: async (login, branchId) => permitted && (await host.registry.get(branchId))?.createdBy === login.userId,
    servedModelId: (m) => m,
    mainHead: () => host.main.store.head(),
    landDeps,
    convert: (input) => ({ result: fetchAndRead(input), cancel() {} }),
    allowedSource: (s) => s === base + "/synthetic.ifc",
  });
  authority = startAuthority();
  const server = createServer((req, res) => void (async () => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname === "/synthetic.ifc" && req.method === "GET") {
      sourceReads++;
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": file.byteLength });
      res.end(file);
    } else if (!(await authority.handle(req, res, url))) { res.writeHead(404); res.end(); }
  })().catch((error: unknown) => { res.writeHead(500); res.end(String(error)); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const fetchAt = (pathname: string, method: "GET" | "POST" = "GET", data?: object, token = person.id) =>
    fetch(base + pathname, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const start = async () => {
    const opened = await fetchAt("/models/site-1/import", "POST", {
      name: "Wall evidence", personName: person.name, referenceId: "ref-wall", versionId: "ver-wall-1", label: "Synthetic placed walls",
      disciplines: ["architecture"], sourceUrl: base + "/synthetic.ifc", sha256,
    });
    expect(opened.status).toBe(202);
    const { runId } = await opened.json() as { runId: string };
    const path = "/models/site-1/import/" + runId;
    for (let i = 0; i < 50; i++) {
      const response = await fetchAt(path);
      const progress = await response.json() as NonNullable<Awaited<ReturnType<ImportService["progress"]>>>;
      if (progress.status === "done") {
        const row = progress.report?.objectEvidence?.rows.find((x) => x.name === (kind === "wall" ? "Reference wall" : "Reference slab"));
        if (row?.outcome !== "converted" || !progress.branch) throw new Error("Missing converted element");
        if (!row.repairPreview) throw new Error("Missing checked repair");
        const branch = await host.open(progress.branch.modelId);
        if (!branch) throw new Error("Missing branch");
        return { branch, path, branchId: progress.branch.modelId, row, preview: row.repairPreview, runId,
          body: { referenceId: "ref-wall", branchModelId: progress.branch.modelId, elementId: row.elementId, revision: row.repairPreview.revision } };
      }
      if (progress.status === "failed") throw new Error(progress.error ?? "Import failed");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Import did not finish");
  };
  return {
    file, sha256, runs, fetchAt, start, main: () => host.main.store.head(), open: (id: string) => host.open(id),
    revoke: () => { permitted = false; }, race: () => { racing = true; }, sourceReads: () => sourceReads,
    async closeBranch(id: string) { await host.registry.close(id, "fixture"); },
    async restart() {
      host = await InMemoryBranchHost.start(fixtureModel(), {}, null, {}, await host.snapshot());
      authority = startAuthority();
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

it("checks actual IFC bytes and saves one approved wall offset from the same persisted run after restart", async () => {
  const env = await fixture();
  try {
    const initial = await env.main();
    const proposal = await env.start();
    const copyBefore = await proposal.branch.store.head();
    expect(copyBefore.revision).toBe(proposal.preview.revision);
    const original = readIfcSource(env.file.toString("utf8"), { sourceId: "ver-wall-1", label: "Synthetic walls", disciplines: ["architecture"] });
    const wall = original.products.find((p) => p.name === "Reference wall");
    expect(wall && verticalPrism(wall.geometry)?.bottom).toBeCloseTo(150);
    expect(copyBefore.elements[proposal.row.elementId]).not.toHaveProperty("placement");
    expect(env.sourceReads()).toBe(1);
    await env.restart();
    const exactAnswer = await env.fetchAt(proposal.path + "/repair", "POST", proposal.body);
    expect(exactAnswer.status).toBe(200);
    expect(await exactAnswer.json()).toEqual({
      status: "saved", branchModelId: proposal.branchId, elementId: proposal.row.elementId,
      sourceVersionId: "ver-wall-1", sourceSha256: env.sha256, revision: copyBefore.revision + 1,
    });
    const reopened = await env.open(proposal.branchId);
    if (!reopened) throw new Error("Proposal lost on restart");
    const final = await reopened.store.head();
    expect(final.elements[proposal.row.elementId]).toMatchObject({
      kind: "wall", placement: { kind: "line", startOffsetMm: 150, endOffsetMm: 150 },
    });
    expect(Object.keys(final.elements).filter((id) => canonicalJson(final.elements[id]) !== canonicalJson(copyBefore.elements[id]))).toEqual([proposal.row.elementId]);
    expect(final.connections).toEqual(copyBefore.connections);
    expect((await reopened.store.changesSince(copyBefore.revision)).map(({ command, actor }) => [command.type, actor.id])).toEqual([["set_element_placement", person.id]]);
    expect((await env.fetchAt(proposal.path + "/repair", "POST", proposal.body)).status).toBe(409);
    expect((await reopened.store.head()).revision).toBe(final.revision);
    expect(await env.main()).toEqual(initial);
    const fetched = Buffer.from(await (await env.fetchAt("/synthetic.ifc")).arrayBuffer());
    expect(createHash("sha256").update(fetched).digest("hex")).toBe(env.sha256);
    expect(fetched).toEqual(env.file);
    expect(env.sourceReads()).toBe(2); // Initial conversion and independent readback, not repair.
  } finally { await env.close(); }
});

it("refuses other users, branch and run mismatches, dimensions from the caller, and revoked or closed proposals", async () => {
  const env = await fixture();
  try {
    const first = await env.start();
    const path = first.path + "/repair";
    const view = await first.branch.store.head();
    expect((await env.fetchAt(path, "POST", first.body, "fixture-reader")).status).toBe(404);
    expect((await env.fetchAt(path, "POST", first.body, "no-login")).status).toBe(401);
    expect((await env.fetchAt(path, "POST", { ...first.body, sourceElevation: 100 })).status).toBe(400);
    expect((await env.fetchAt(path, "POST", { ...first.body, elementId: "not-the-wall" })).status).toBe(404);
    expect((await env.fetchAt(path, "POST", { ...first.body, referenceId: "other-ref" })).status).toBe(404);
    expect((await env.fetchAt(path, "POST", { ...first.body, branchModelId: "site-1" })).status).toBe(404);
    expect((await env.fetchAt(path.replace("/site-1/", "/site-2/"), "POST", first.body)).status).toBe(404);
    env.revoke();
    expect((await env.fetchAt(path, "POST", first.body)).status).toBe(404);
    expect(await first.branch.store.head()).toEqual(view);
    expect(env.sourceReads()).toBe(1);
  } finally { await env.close(); }

  const other = await fixture();
  try {
    const first = await other.start();
    await other.closeBranch(first.branchId);
    expect((await other.fetchAt(first.path + "/repair", "POST", first.body)).status).toBe(409);
    expect((await first.branch.store.head()).revision).toBe(first.preview.revision);
  } finally { await other.close(); }
});

it.each(["wall", "slab"] as const)("does not rebase the reviewed %s repair across an unrelated write that wins after preflight", async (kind) => {
  const env = await fixture(kind);
  try {
    const first = await env.start();
    env.race();
    const refused = await env.fetchAt(first.path + "/repair", "POST", first.body);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: expect.stringMatching(/changed after this edit was reviewed/) });
    const current = await first.branch.store.head();
    expect(current.elements["new-level"]).toMatchObject({ kind: "level", elevationMm: 7100 });
    expect(current.elements[first.row.elementId]).not.toHaveProperty("placement");
    expect((await first.branch.store.changesSince(first.preview.revision)).map(({ command }) => command.type)).toEqual(["create_level"]);
  } finally { await env.close(); }
});

it("reopens the exact original bytes and saved proposal, restores the slab top and leaves its neighbour alone", async () => {
  const env = await fixture("slab");
  try {
    const initial = await env.main();
    const proposal = await env.start();
    const before = await proposal.branch.store.head();
    expect(proposal.preview).toMatchObject({ kind: "slab-top", currentElevation: 0, sourceElevation: 400, offsetAboveLevel: 400 });
    expect(before.elements[proposal.row.elementId]).toMatchObject({ kind: "slab", thickness: 100 });
    expect(before.elements[proposal.row.elementId]).not.toHaveProperty("placement");
    const shapeOf = (text: string, guid: string) => {
      const source = readIfcSource(text, { sourceId: "ver-wall-1", label: "Synthetic evidence", disciplines: ["architecture"] });
      const p = source.products.find((product) => product.sourceId === guid);
      return p && verticalPrism(p.geometry);
    };
    const exportOf = (model: ModelState) => exportIfc({ model, project: { id: "synthetic", name: "Synthetic evidence" },
      fileName: "synthetic.ifc", timeStamp: "2026-01-01T00:00:00Z" }).text;
    const source = shapeOf(env.file.toString("utf8"), proposal.row.sourceId);
    expect(source).toMatchObject({ bottom: 300, top: 400 });
    expect(shapeOf(exportOf(before), proposal.row.sourceId)).toMatchObject({ bottom: -100, top: 0 });
    expect((await env.fetchAt(proposal.path + "/repair", "POST", { ...proposal.body, offsetMm: 12 })).status).toBe(400);
    expect((await env.fetchAt(proposal.path + "/repair", "POST", proposal.body, "fixture-reader")).status).toBe(404);
    await env.restart();
    const answer = await env.fetchAt(proposal.path + "/repair", "POST", proposal.body);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ sourceSha256: env.sha256, sourceVersionId: "ver-wall-1", revision: before.revision + 1 });
    const reopened = await env.open(proposal.branchId);
    if (!reopened) throw new Error("Missing saved proposal");
    const after = await reopened.store.head();
    expect(after.elements[proposal.row.elementId]).toMatchObject({ kind: "slab", thickness: 100, placement: { kind: "area", offsetMm: 400, vertical: "top" } });
    expect(shapeOf(exportOf(after), proposal.row.sourceId)).toEqual(source);
    expect(Object.keys(after.elements).filter((id) => canonicalJson(after.elements[id]) !== canonicalJson(before.elements[id]))).toEqual([proposal.row.elementId]);
    expect(after.connections).toEqual(before.connections);
    expect(await env.main()).toEqual(initial);
    const bytes = Buffer.from(await (await env.fetchAt("/synthetic.ifc")).arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(env.sha256);
    expect(bytes).toEqual(env.file);
    expect((await env.fetchAt(proposal.path + "/repair", "POST", proposal.body)).status).toBe(409);
  } finally { await env.close(); }
});

it.each(["duplicated", "too-high"] as const)("does not offer the scoped slab repair on a %s source", async (variant) => {
  const env = await fixture(variant);
  try { await expect(env.start()).rejects.toThrow("Missing checked repair"); }
  finally { await env.close(); }
});
