/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, type Command, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, readDesignVariantReview, type DesignVariantReviewSpec, type SyncClient } from "../src";
import { attach, avery, expectAnswer, jordan, settle, type Attached } from "./support/b8-branch-host";

const MODEL = "controlled-variant-demo";
const START: ModelState = { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const outline = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }];
const upper = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }];

const post = async (attached: Attached, command: Command) => {
  const sent = attached.client.submit(command);
  if (!sent.ok) throw new Error(JSON.stringify(sent.error));
  await settle();
  if (attached.outcomes.at(-1)?.status !== "committed") throw new Error(JSON.stringify(attached.outcomes.at(-1)));
};
const save = async (client: SyncClient, name: string) => expectAnswer(await client.request({ type: "version_save", name }), "version_saved").version;
const pin = ({ versionId, revision }: SavedVersion) => ({ versionId, revision });

it("compares separate authorized branches from the same frozen revision without merging, publishing or reading later edits", async () => {
  const host = await InMemoryBranchHost.start(START);
  const mainAuthor = attach(host.main.hub, avery, "variant-main-author", { modelId: MODEL });
  const clients = [mainAuthor.client];
  try {
    await settle();
    await post(mainAuthor, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    await post(mainAuthor, { type: "create_element_type", typeId: "wall-one", name: "Assembly example 1", forKinds: ["wall"], values: { "arch.fire_resistance": 1 } });
    await post(mainAuthor, { type: "create_element_type", typeId: "wall-two", name: "Assembly example 2", forKinds: ["wall"], values: { "arch.fire_resistance": 2 } });
    await post(mainAuthor, { type: "create_element", elementId: "assembly", kind: "wall", levelId: "L1", typeId: "wall-one",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } });
    await post(mainAuthor, { type: "create_element", elementId: "slab", kind: "slab", levelId: "L1", placement: { kind: "area", outline }, size: { thicknessMm: 200 } });
    await post(mainAuthor, { type: "create_space", spaces: [{ spaceId: "room", levelId: "L1", number: "01", name: "Initial room", origin: { kind: "drawn" }, outline }] });
    const frozen = await save(mainAuthor.client, "Frozen design baseline");
    const make = async (name: string, fromRevision: number) => {
      const { branch } = expectAnswer(await mainAuthor.client.request({ type: "branch_create", name, fromRevision }), "branch_saved");
      const served = await host.open(branch.modelId);
      if (!served) throw new Error("Branch not served");
      const author = attach(served.hub, avery, name + "-author", { modelId: branch.modelId });
      const reader = attach(served.hub, jordan, name + "-reader", { modelId: branch.modelId, canWrite: false });
      clients.push(author.client, reader.client);
      await settle();
      return { branch, author, reader, served };
    };
    const west = await make("west", frozen.revision);
    const east = await make("east", frozen.revision);
    await post(west.author, { type: "edit_space", spaceId: "room", outline: upper, name: "Hidden draft raw room name" });
    await post(west.author, { type: "set_element_type", elementIds: ["assembly"], typeId: "wall-two" });
    const westPin = await save(west.author.client, "West frozen option");
    await post(west.author, { type: "move_line_end", elementId: "assembly", end: "end", to: { x: 5300, y: 0 } });
    await post(east.author, { type: "set_element_thickness", elementIds: ["slab"], thicknessMm: 300 });
    const eastPin = await save(east.author.client, "East frozen option");
    await post(mainAuthor, { type: "edit_space", spaceId: "room", name: "Newer main model name" });
    const wrong = await make("later-base", (await host.main.store.head()).revision);
    const wrongPin = await save(wrong.author.client, "Wrong base version");
    const mainReader = attach(host.main.hub, jordan, "variant-main-reader", { modelId: MODEL, canWrite: false }).client;
    clients.push(mainReader);
    await settle();
    const mainBefore = JSON.stringify(await host.main.store.head()), westBefore = JSON.stringify(await west.served.store.head());
    const review = (title: string, branchId: string, saved: SavedVersion) => ({ title, branchId, saved: pin(saved),
      requirements: [{ id: "R-1", statement: "Preserve receiving access", reference: "Approved design brief, note 4" }],
      openAssumptions: [{ id: "A-1", statement: "Check equipment envelope" }],
      reviewRoles: [{ id: "ARCH", role: "Architecture reviewer", forInterfaceIds: ["flow"] }] });
    const request = jest.spyOn(mainReader, "request");
    const branchRequest = jest.spyOn(west.reader.client, "request");
    const spec: DesignVariantReviewSpec = { baseModelId: MODEL, frozenBase: pin(frozen), elementIds: ["room", "assembly", "slab", "not-present"],
      interfaces: [{ id: "flow", label: "Receiving layout", elementIds: ["room", "assembly"] },
        { id: "support", label: "Structural interface", elementIds: ["slab"] },
        { id: "missing", label: "Missing member", elementIds: ["not-present"] }],
      variants: [review("West", west.branch.branchId, westPin), review("East", east.branch.branchId, eastPin),
        review("Wrong", wrong.branch.branchId, wrongPin)] };
    const readers = new Map([[west.branch.modelId, west.reader.client], [east.branch.modelId, east.reader.client], [wrong.branch.modelId, wrong.reader.client]]);
    const result = await readDesignVariantReview(mainReader, readers, spec);
    expect(result).toMatchObject({
      schema: "design-variant-review/1", purpose: "review_only", state: "review_packet", frozenBase: pin(frozen),
      variants: [
        { state: "compared", saved: pin(westPin), reviewRoles: [{ role: "Architecture reviewer" }], openAssumptions: [{ id: "A-1" }],
          deltas: [{ state: "changed", changed: ["geometry", "modeled_requirements"] }, { state: "changed", changed: ["assembly_type"] },
            { state: "unchanged" }, { state: "absent_both" }],
          interfaces: [{ state: "changed_in_scope", affectedIds: ["room", "assembly"] }, { state: "unchanged_in_scope", affectedIds: [] }, { state: "unresolved" }] },
        { state: "compared", saved: pin(eastPin), interfaces: [{ state: "unchanged_in_scope" }, { state: "changed_in_scope", affectedIds: ["slab"] }, { state: "unresolved" }] },
        { state: "not_reviewed", reason: expect.stringMatching(/requested frozen base/) },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("Hidden draft raw room name");
    expect(request.mock.calls.map(([r]) => r.type)).toEqual(["version_list", "branch_list", "state_at"]);
    expect(branchRequest.mock.calls.map(([r]) => r.type)).toEqual(["version_list", "state_at"]);
    expect(JSON.stringify(await host.main.store.head())).toEqual(mainBefore);
    expect(JSON.stringify(await west.served.store.head())).toEqual(westBefore);
    await expect(readDesignVariantReview(mainReader, new Map(), { ...spec, variants: [spec.variants[0]!] })).resolves.toMatchObject({
      variants: [{ state: "not_reviewed", reason: expect.stringMatching(/authorized reader/) }], });
    await expect(readDesignVariantReview(mainReader, readers, { ...spec, frozenBase: { ...pin(frozen), revision: 0 } })).resolves.toMatchObject({ state: "not_reviewed" });
  } finally {
    clients.forEach((client) => client.dispose());
  }
});
