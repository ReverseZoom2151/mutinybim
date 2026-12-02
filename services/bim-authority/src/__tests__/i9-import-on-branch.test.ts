/**
 * @jest-environment node
 *
 * i9-import-on-branch and i9-import-is-server-only: opening a linked model
 * as a proposal makes a new branch from Main's head and lands the converted
 * records on it in chunks (server-only `import_elements` revisions, the
 * person's name on each); Main never changes; Cancel closes the half-made
 * branch; a client can't send `import_elements`; and the person who opened
 * the proposal may edit it with only read access to Main, nobody else.
 *
 * Fails on round 8b's code: there was no import command, no server path to
 * land one and no proposal owner.
 */
import { IMPORT_SERVER_ONLY_REFUSAL, asRevision, editableLinePlacement, executeCommand, planIfcImport, verticalPrism, withUpgradePolicy, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { architectureAndStructure, hostModel, IfcText } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { ImportService, InMemoryImportRuns, landImportOnBranch, proposalOwnerCanWrite, type ImportLandDeps, type RunningConvert } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function main(): ModelState {
  return { ...hostModel(), modelId: "site-1" };
}

function source(collectObjectEvidence = true) {
  return readIfcSource(architectureAndStructure().text, { sourceId: "ver-arch-1", label: "Main St shell", disciplines: ["architecture", "structure"], collectObjectEvidence });
}

function depsFor(host: InMemoryBranchHost): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id, "test")),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

describe("i9-import-on-branch", () => {
  it.each([["mm", false], ["ft", false], ["mm", true]] as const)("previews a wall base only with supported units and the import revision (%s, head moved: %p)", async (unit, moved) => {
    const text = IfcText.start(unit);
    text.storey("Level 1", 0);
    const units = (mm: number) => mm / (unit === "mm" ? 1 : 304.8);
    const addWall = (name: string, y: number, base: number) => {
      const shape = text.body([text.extrude(text.rect(units(6000), units(200), [units(3000), 0]), units(3000))]);
      return text.product("Level 1", "IFCWALL", name, [0, units(y), units(base)], shape, ".STANDARD.");
    };
    addWall("Wall on level", 0, 0);
    const cut = addWall("Wall with door", 4000, 150);
    text.door("Level 1", cut, [0, units(4000)], units(2000), units(900), units(2100), "D1");
    addWall("Raised wall", 8000, 150);
    addWall("Later raised wall", 12000, 175);
    const file = new TextEncoder().encode(text.text());
    const exact = file.slice();
    const source = readIfcSource(new TextDecoder().decode(file), { sourceId: "ver-wall-base", label: "Sample walls", disciplines: ["architecture"], collectObjectEvidence: true });
    expect(source.explicitMetricLength).toBe(unit === "mm" ? true : undefined);
    const sourceWall = source.products.find((product) => product.name === "Raised wall");
    if (!sourceWall) throw new Error("expected a readable raised wall");
    expect(verticalPrism(sourceWall.geometry)?.bottom).toBeCloseTo(150);
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const deps = depsFor(host);
    const openBranch = deps.openBranch;
    const result = await landImportOnBranch({
      ...deps,
      async openBranch(id) {
        const seq = await openBranch(id);
        if (!moved) return seq;
        return {
          ...seq,
          // Simulate seeing another saved revision by the time the receipt reads the finished branch.
          async head() {
            const head = await seq.head();
            return head.revision > before.revision ? { ...head, revision: asRevision(head.revision + 1) } : head;
          },
          submit: seq.submit.bind(seq),
          ...(seq.upgradePolicy ? { upgradePolicy: seq.upgradePolicy.bind(seq) } : {}),
        };
      },
    }, { main: before, source, referenceId: "ref-wall", sourceKey: "v1", branchName: "Proposal: walls", actor: rao });
    if (result.status !== "done") throw new Error("expected a proposal");
    const branch = await host.open(result.branch.modelId);
    const head = await branch?.store.head();
    const rows = result.report.objectEvidence?.rows ?? [];
    if (unit === "mm" && !moved) {
      const raised = rows.find((row) => row.name === "Raised wall");
      if (raised?.outcome !== "converted") throw new Error("expected a converted wall");
      const options = { model: before, referenceId: "ref-wall", sourceKey: "v1" };
      expect(planIfcImport(source, options).fieldProbes?.get(raised.elementId)).toContainEqual({ kind: "wall-base-elevation", sourceElevation: { kind: "length", unit: "mm", value: 150 } });
      expect(head?.modelId).toBe(result.branch.modelId);
      if (!branch || !head) throw new Error("expected a branch");
      const wall = head.elements[raised.elementId];
      if (!wall) throw new Error("expected a wall");
      const placement = editableLinePlacement(wall, head.elements);
      expect(placement).not.toBeNull();
      if (placement) {
        const answer = withUpgradePolicy(branch.sequencer.upgradePolicy(), () =>
          executeCommand(head, { type: "set_element_placement", elementId: wall.id, placement: { ...placement, startOffsetMm: 150, endOffsetMm: 150 } }, { actorId: rao.id }));
        expect(answer.ok ? answer.changedIds : answer.error).toEqual([wall.id]);
      }
    }
    const offered = rows.filter((row) => row.outcome === "converted" && row.repairPreview);
    if (unit === "mm" && !moved) {
      expect(offered).toEqual([expect.objectContaining({
        name: "Raised wall",
        repairPreview: { kind: "wall-base", branchModelId: result.branch.modelId, revision: head?.revision,
          unit: "mm", currentElevation: 0, sourceElevation: 150, offsetAboveLevel: 150 },
      })]);
      const raised = offered[0];
      if (!raised || raised.outcome !== "converted") throw new Error("expected an imported wall");
      expect(head?.elements[raised.elementId]).toMatchObject({ kind: "wall", provenance: { source: "ver-wall-base", ifcGlobalId: raised.sourceId } });
      expect(head?.elements[raised.elementId]).not.toHaveProperty("placement");
    } else {
      expect(offered).toHaveLength(0);
    }
    expect(await host.main.store.head()).toEqual(before);
    expect(file).toEqual(exact);
    expect((await branch?.store.changesSince(result.branch.baseRevision))?.map((change) => change.command.type)).toEqual(["import_elements"]);
  });

  it("lands every converted record on a new branch in chunks, as the person; Main is unchanged", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const result = await landImportOnBranch(depsFor(host), { main: before, source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Proposal: Main St shell", actor: rao, chunkSize: 3 });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    // Round 14 A14: the roof and the stair import as records too (two more). The 300 × 500 steel beam's
    // section isn't in the library, so it stays in the linked model (#282): 9 land in 3 chunks of 3.
    expect(result.revisions).toBe(3);
    expect(result.landed).toBe(9);
    const branch = await host.open(result.branch.modelId);
    const head = await branch?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.map((e) => e.kind).sort()).toEqual(["architecture.roof", "architecture.stair", "column", "level", "opening", "room", "slab", "wall", "wall"]);
    const receipt = result.report.objectEvidence;
    expect(receipt?.total).toBe(10);
    expect(receipt?.rows).toHaveLength(10);
    const byName = new Map(receipt?.rows.map((row) => [row.name, row]));
    const wall = byName.get("Wall A");
    const archSource = source();
    const sourceWall = archSource.products.find((product) => product.name === "Wall A");
    expect(wall).toMatchObject({ outcome: "converted", sourceId: sourceWall?.sourceId, entity: "IfcWall", classLabel: "Walls" });
    expect(wall?.outcome === "converted" && head?.elements[wall.elementId]).toMatchObject({ kind: "wall", provenance: { ifcGlobalId: sourceWall?.sourceId } });
    expect(byName.get("B1")).toMatchObject({ outcome: "linked", entity: "IfcBeam", reason: expect.stringMatching(/section/) });
    expect(byName.get("Storefront")).toMatchObject({ outcome: "unreadable", entity: "IfcCurtainWall", sourceId: expect.stringMatching(/^[0-9A-Za-z_$]{22}$/), reason: expect.stringMatching(/no shape of its own/) });
    const changes = await branch?.store.changesSince(result.branch.baseRevision);
    expect(changes?.map((c) => [c.command.type, c.actor.name])).toEqual([["import_elements", "J. Rao"], ["import_elements", "J. Rao"], ["import_elements", "J. Rao"]]);
    // Main: same revision, none of the imported records.
    const after = await host.main.store.head();
    expect(after.revision).toBe(before.revision);
    expect(Object.keys(after.elements).some((id) => id.startsWith("imp."))).toBe(false);
    expect(result.branch).toMatchObject({ baseModelId: "site-1", name: "Proposal: Main St shell", createdBy: rao.id, state: "open" });
  });

  it("Cancel between chunks closes the half-made branch and leaves Main alone", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    let progressed = 0;
    const result = await landImportOnBranch(depsFor(host), {
      main: before,
      source: source(),
      referenceId: "ref-arch",
      sourceKey: "v1",
      branchName: "Stopped",
      actor: rao,
      chunkSize: 2,
      onProgress: () => void (progressed += 1),
      isCancelled: () => progressed >= 2,
    });
    expect(result.status).toBe("cancelled");
    expect(result.report.objectEvidence).toBeUndefined();
    const branches = await host.registry.list("site-1");
    expect(branches.map((b) => b.state)).toEqual(["closed"]);
    expect((await host.main.store.head()).revision).toBe(before.revision);
  });

  it("reports what could not convert even when no proposal could be made", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const archSource = source();
    const answer = await landImportOnBranch(depsFor(host), {
      main: before,
      source: { ...archSource, products: archSource.products.filter((product) => product.name === "B1") },
      referenceId: "ref-arch",
      sourceKey: "v1",
      branchName: "Proposal with no conversion",
      actor: rao,
    });
    expect(answer.status).toBe("nothing");
    expect(await host.registry.list("site-1")).toHaveLength(0);
    expect(answer.report.objectEvidence?.rows.map((row) => row.outcome).sort()).toEqual(["linked", "unreadable"]);
  });

  it("compares only measured wall fields after landing and keeps unread values separate from a changed value", async () => {
    const text = IfcText.start("mm");
    text.storey("Level 1", 0);
    const west = text.wall("Level 1", "West wall", [0, 0], 6000, 200, 3000);
    text.wall("Level 1", "East wall", [0, 2000], 6000, 200.04, 3000);
    text.pset("Pset_WallCommon", [west], { IsExternal: true, LoadBearing: "yes", FireRating: "1 HR" });
    const source = readIfcSource(text.text(), { sourceId: "ver-wall", label: "Sample walls", disciplines: ["architecture"], collectObjectEvidence: true });
    const host = await InMemoryBranchHost.start(main());
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source, referenceId: "ref-wall", sourceKey: "v1", branchName: "Proposal: walls", actor: rao });
    expect(result.status).toBe("done");
    const byName = new Map(result.report.objectEvidence?.rows.map((row) => [row.name, row]));
    const westRow = byName.get("West wall");
    expect(westRow?.outcome).toBe("converted");
    expect(westRow?.outcome === "converted" && westRow.fieldChecks).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Wall thickness", outcome: "preserved", sourceValue: { kind: "length", unit: "mm", value: 200 }, branchValue: { kind: "length", unit: "mm", value: 200 } }),
      expect.objectContaining({ sourceField: "Pset_WallCommon.IsExternal", outcome: "preserved", sourceValue: { kind: "boolean", value: true }, branchValue: { kind: "boolean", value: true } }),
      expect.objectContaining({ sourceField: "Pset_WallCommon.LoadBearing", outcome: "unread", sourceValue: null, branchValue: null }),
    ]));
    expect(westRow?.outcome === "converted" && westRow.fieldChecks?.map((row) => row.sourceField)).not.toContain("Pset_WallCommon.FireRating");
    expect(byName.get("East wall")).toMatchObject({
      outcome: "converted",
      fieldChecks: [expect.objectContaining({ label: "Wall thickness", outcome: "changed", sourceValue: { kind: "length", unit: "mm", value: 200.04 }, branchValue: { kind: "length", unit: "mm", value: 200 } })],
    });
  });
});

describe("i9-import-is-server-only", () => {
  it("the hub refuses a client's import_elements in plain words, and the kernel refuses it without the server's records", async () => {
    const host = await InMemoryBranchHost.start(main());
    const before = await host.main.store.head();
    const heard: string[] = [];
    const raw = { id: "raw-rao", send: (data: string) => heard.push(data) };
    host.main.hub.join(raw, { actorId: rao.id, canWrite: true });
    const forged = { type: "import_elements", sourceId: "ver-x", label: "Forged", chunk: 1, of: 1 };
    await host.main.hub.handle(raw, JSON.stringify({ type: "command", request: { idempotencyKey: "forged-import-1", baseRevision: before.revision, actor: rao, command: forged } }));
    await settle();
    const answers = heard.map((h): unknown => JSON.parse(h));
    expect(answers).toContainEqual({ type: "outcome", idempotencyKey: "forged-import-1", outcome: { status: "rejected", error: expect.objectContaining({ code: "forbidden", message: IMPORT_SERVER_ONLY_REFUSAL }) } });
    expect((await host.main.store.head()).revision).toBe(before.revision);
    const direct = executeCommand(before, { type: "import_elements", sourceId: "ver-x", label: "Forged", chunk: 1, of: 1 });
    expect(direct).toEqual({ ok: false, error: { code: "forbidden", message: IMPORT_SERVER_ONLY_REFUSAL, elementIds: [] } });
  });
});

describe("i9 proposal owner (product decision answer 7)", () => {
  it("the person who opened a proposal may edit it with read access to Main; another reader may not; Main never", async () => {
    const runs = new InMemoryImportRuns();
    await runs.create({ id: "11111111-1111-4111-8111-111111111111", baseModelId: "site-1", createdBy: rao.id, referenceId: "ref", sourceVersionId: "ver", sourceSha256: "a".repeat(64), hostJobId: null, status: "converting" });
    await runs.update("11111111-1111-4111-8111-111111111111", { status: "done", branchModelId: "site-1~abc" });
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: rao.id, canRead: true, canWrite: false })).toBe(true);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: "user-other", canRead: true, canWrite: false })).toBe(false);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1~abc", userId: rao.id, canRead: false, canWrite: false })).toBe(false);
    expect(await proposalOwnerCanWrite(runs, { modelId: "site-1", userId: rao.id, canRead: true, canWrite: false })).toBe(false);
  });
});

describe("i9 import service", () => {
  it("runs a conversion to a branch, reports progress to its starter only, and Cancel during conversion makes no branch", async () => {
    const host = await InMemoryBranchHost.start(main());
    const runs = new InMemoryImportRuns();
    let release: (() => void) | null = null;
    const service = new ImportService({
      runs,
      verify: async (token) => ({ userId: token }),
      canRead: async () => true,
      servedModelId: (m) => m,
      mainHead: () => host.main.store.head(),
      landDeps: () => depsFor(host),
      convert: ({ read }): RunningConvert => {
        let cancel: (reason: Error) => void = () => undefined;
        const result = new Promise<ReturnType<typeof source>>((resolve, reject) => {
          cancel = reject;
          release = () => resolve(source(read.collectObjectEvidence ?? false));
        });
        return { result, cancel: () => cancel(new Error("stopped")) };
      },
      allowedSource: () => true,
    });
    const body = { name: "Proposal", personName: "J. Rao", referenceId: "ref-arch", versionId: "ver-arch-1", label: "Main St shell", disciplines: ["architecture"], sourceUrl: "https://example.invalid/storage/v1/object/sign/x", sha256: "b".repeat(64) };
    const runId = await service.start("site-1", { userId: rao.id }, body);
    expect((await service.progress(runId, { userId: rao.id }))?.status).toBe("converting");
    expect(await service.progress(runId, { userId: "user-other" })).toBeNull();
    const releaseNow: () => void = release ?? (() => undefined);
    releaseNow();
    for (let i = 0; i < 20 && (await service.progress(runId, { userId: rao.id }))?.status !== "done"; i++) await settle();
    const done = await service.progress(runId, { userId: rao.id });
    expect(done).toMatchObject({ status: "done", landed: 9, report: { converted: 8 } });
    expect(done?.report?.objectEvidence?.rows.length).toBe(10);
    expect(await service.progress(runId, { userId: "user-other" })).toBeNull();
    expect(done?.branch?.modelId).toMatch(/^site-1~/);
    expect(runs.rows.get(runId)).toMatchObject({ status: "done", branchModelId: done?.branch?.modelId });
    expect(runs.rows.get(runId)?.report?.objectEvidence).toEqual(done?.report?.objectEvidence);

    expect(runs.rows.get(runId)?.hostJobId).toBeNull();

    // The host's own record of the import is kept with the run, under its current or its earlier wire name.
    const second = await service.start("site-1", { userId: rao.id }, { ...body, name: "Second", hoursJobId: "job-earlier-name" });
    expect(runs.rows.get(second)?.hostJobId).toBe("job-earlier-name");
    expect(service.cancel(second, { userId: "user-other" })).toBe(false);
    expect(service.cancel(second, { userId: rao.id })).toBe(true);
    for (let i = 0; i < 20 && (await service.progress(second, { userId: rao.id }))?.status === "converting"; i++) await settle();
    expect(await service.progress(second, { userId: rao.id })).toMatchObject({ status: "cancelled", branch: null, error: "Stopped. Nothing was converted and Main didn't change." });
    expect((await host.registry.list("site-1")).map((b) => b.name)).toEqual(["Proposal"]);
  });
});
