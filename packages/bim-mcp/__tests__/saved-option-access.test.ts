/** @jest-environment node */
import { resolve } from "node:path";
import { forkState, type Command, type SavedVersion } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES, units } from "@permitzip/bim-script";
import { InMemoryBranchHost, InMemorySavedOptionBatchCatalogStore, InMemorySavedOptionSelectionStore,
  SavedDesignOptionCatalog, SavedDesignOptionSelections, prepareSavedDesignOptionBatch } from "@permitzip/bim-sync";
import { attach, avery, expectAnswer, settle, type Attached } from "../../bim-sync/__tests__/support/b8-branch-host";
import { runExample } from "../src/examples";
import { compareSavedOptionAccess, type OpenCompleteSavedOption } from "../src/saved-option-access";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const pin = ({ revision, versionId }: SavedVersion) => ({ revision, versionId });
async function post(attached: Attached, command: Command): Promise<void> {
  const submitted = attached.client.submit(command);
  if (!submitted.ok) throw new Error(JSON.stringify(submitted.error));
  await settle();
  if (attached.outcomes.at(-1)?.status !== "committed") throw new Error("Native option edit did not commit.");
}

it("compares saved access samples without reading later geometry or changing either option when one is selected", async () => {
  const { model } = await runExample(KIT_EXAMPLE_SOURCES["passage-widths"]!, { repoRoot: resolve(__dirname, "../../.."), modelId: "options" });
  const level = Object.values(model.elements).find((row) => row.kind === "level");
  if (!level) throw new Error("Passage level missing.");
  const host = await InMemoryBranchHost.start(model);
  const author = attach(host.main.hub, avery, "main", { modelId: model.modelId });
  const clients = [author.client];
  try {
    await settle();
    await post(author, { type: "create_element", kind: "slab", elementId: "shell", levelId: level.id,
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 1400 }, { x: 0, y: 1400 }] },
      size: { thicknessMm: 200 } });
    const program = (x: number, w: number) => [{ x, y: 200 }, { x: x + w, y: 200 }, { x: x + w, y: 1200 }, { x, y: 1200 }];
    await post(author, { type: "create_space", spaces: [
      { spaceId: "west-program", levelId: level.id, number: "P01", name: "Program west", origin: { kind: "drawn" }, outline: program(200, 2200) },
      { spaceId: "east-program", levelId: level.id, number: "P02", name: "Program east", origin: { kind: "drawn" }, outline: program(3300, 2200) },
    ] });
    const base = expectAnswer(await author.client.request({ type: "version_save", name: "Common base" }), "version_saved").version;
    const branch = async (label: string, widthMm: number) => {
      const row = expectAnswer(await author.client.request({ type: "branch_create", name: label, fromRevision: base.revision }), "branch_saved").branch;
      const server = await host.open(row.modelId);
      if (!server) throw new Error("Option not served.");
      const editor = attach(server.hub, avery, label, { modelId: row.modelId });
      clients.push(editor.client);
      await settle();
      await post(editor, { type: "delete_elements", ids: ["passage-door"], policy: "refuse" });
      await post(editor, { type: "create_hosted", kind: "opening", elementId: "option-door", hostId: "passage-divider-1",
        openingType: "door", s: 700, side: 1, size: { widthMm, heightMm: 2100 } });
      if (widthMm === 1000) await post(editor, { type: "edit_space", spaceId: "east-program", outline: program(3300, 2400) });
      const saved = expectAnswer(await editor.client.request({ type: "version_save", name: label }), "version_saved").version;
      return { row, server, editor, saved };
    };
    const [left, right] = [await branch("One", 760), await branch("Two", 1000)];
    await post(left.editor, { type: "create_element", kind: "column", elementId: "later-obstruction", levelId: level.id,
      placement: { kind: "point", position: { x: 1700, y: 700 } }, size: { widthMm: 250, depthMm: 250, heightMm: 2600 } });
    const readers = new Map([[left.row.modelId, left.editor.client], [right.row.modelId, right.editor.client]]);
    const prepared = await prepareSavedDesignOptionBatch(author.client, readers, { baseModelId: model.modelId, frozenBase: pin(base),
      brief: { title: "Access alternatives", sources: ["Synthetic brief"], envelopeId: "shell", levelIds: [level.id], program: [
        { id: "west-program", label: "West", minimumArea: { kind: "area", value: 2 }, priority: "required" },
        { id: "east-program", label: "East", minimumArea: { kind: "area", value: 2 }, priority: "required" },
      ] }, options: [left, right].map(({ row, saved }) => ({ branchId: row.branchId, title: saved.name, saved: pin(saved) })) },
    { round: "A", recipe: { id: "door-options", version: "1", constraintPolicy: "modeled-only" } });
    if (prepared.state !== "prepared") throw new Error(prepared.reason);
    let allowed = true;
    const catalog = new SavedDesignOptionCatalog(new InMemorySavedOptionBatchCatalogStore(), async (user: string, id) => {
      const reader = id === model.modelId ? author.client : readers.get(id);
      return user === avery.id && reader ? { actorId: user, canPublish: true, reader } : null;
    });
    const published = await catalog.publish(avery.id, model.modelId, prepared.serialized);
    if (published.state !== "published") throw new Error("Option batch not published to test catalog.");
    const selection = { batchId: published.entry.id, left: { branchId: left.row.branchId, ...pin(left.saved) },
      right: { branchId: right.row.branchId, ...pin(right.saved) } };
    const open: OpenCompleteSavedOption<string> = async (user, exactModelId, requested) => {
      const result = [left, right].find(({ row, saved }) => exactModelId === row.modelId &&
        requested.versionId === saved.versionId && requested.revision === saved.revision);
      if (user !== avery.id || !allowed || !result) return null;
      const store = result.server.store;
      return { complete: true, model: forkState(await store.head(), requested.revision, await store.changesSince(requested.revision)),
        stillReadable: async () => allowed };
    };
    const route = { levelId: level.id, roomIds: ["passage-west", "passage-east"], doorIds: ["option-door"], start: at(1, 0.7), end: at(5, 0.7) };
    const spec = { selection, left: route, right: route, target: units.mm(900) };
    const before = await host.snapshot();
    expect(await compareSavedOptionAccess(catalog, open, avery.id, model.modelId, spec)).toMatchObject({
      state: "reviewed", scope: "modeled_samples_only", comparison: { selection, evidence: { changedNativeIds: ["east-program"], rows: expect.arrayContaining([
        expect.objectContaining({ id: "east-program", rightMinusLeftArea: { value: expect.closeTo(0.2, 10), kind: "area" } }),
      ]) } },
      left: { status: "sampled", width: { value: 0.76 }, projectTarget: "below_target" },
      right: { status: "sampled", width: { value: 1 }, projectTarget: "met" },
      rightMinusLeft: { value: 0.24 },
    });
    expect(await compareSavedOptionAccess(catalog, open, avery.id, model.modelId, { ...spec, right: { ...route, doorIds: ["missing"] } }))
      .toMatchObject({ state: "reviewed", right: { status: "not_checked" }, rightMinusLeft: null });
    expect(await compareSavedOptionAccess(catalog, open, avery.id, model.modelId, { ...spec, right: { ...route, end: at(5, 0.8) } }))
      .toEqual({ state: "not_available" });
    expect(await compareSavedOptionAccess(catalog, open, "outsider", model.modelId, spec)).toEqual({ state: "not_available" });
    expect(await compareSavedOptionAccess(catalog, async (...args) => {
      const read = await open(...args);
      return read && { ...read, model: await left.server.store.head() };
    }, avery.id, model.modelId, spec)).toEqual({ state: "not_available" });
    expect(await compareSavedOptionAccess(catalog, async (...args) => {
      const read = await open(...args);
      return read && { ...read, stillReadable: async () => false };
    }, avery.id, model.modelId, spec)).toEqual({ state: "not_available" });

    const decisions = new SavedDesignOptionSelections(catalog, new InMemorySavedOptionSelectionStore());
    expect(await decisions.record(avery.id, model.modelId,
      { selection, winner: selection.right, rationale: "Wider modeled passage sample", unresolvedQuestions: ["Installed width"] }))
      .toMatchObject({ state: "recorded", record: { winner: selection.right } });
    expect(await host.snapshot()).toEqual(before);
    allowed = false;
    expect(await compareSavedOptionAccess(catalog, open, avery.id, model.modelId, spec)).toEqual({ state: "not_available" });
  } finally {
    clients.forEach((client) => client.dispose());
  }
}, 120_000);
