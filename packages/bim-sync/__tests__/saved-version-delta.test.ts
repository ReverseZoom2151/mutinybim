/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, deltaDigest, quantityDeltasBetween, type Command, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import {
  InMemoryBranchHost, QUANTITY_DELTA_MAX_CHANGED, SAVED_VERSION_DELTA_WORDS, readSavedVersionDelta,
  type BranchRequest, type BranchServerMessage, type SavedVersionDeltaReader, type SyncClient,
} from "../src";
import { attach, avery, expectAnswer, jordan, settle } from "./support/b8-branch-host";

/**
 * #2274: the quantity change between two saved versions, resolved through
 * `version_list` and read with `changed_between` / `state_at` only. It equals
 * the kernel's delta over the two full models, reads nothing it doesn't need
 * and saves nothing.
 */
const MODEL = "saved-version-delta";
const START: ModelState = { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function wall(id: string, y: number, length = 4000): Command {
  return { type: "create_element", elementId: id, kind: "wall", levelId: "level", placement: { kind: "line", start: { x: 0, y }, end: { x: length, y } }, size: { thicknessMm: 200 } };
}

let host: InMemoryBranchHost;
let writer: SyncClient;
let client: SyncClient;
let first: SavedVersion;
let second: SavedVersion;
let atFirst: ModelState;
let atSecond: ModelState;

const readerOf = (c: SyncClient): SavedVersionDeltaReader => ({
  request: (m) => c.request(m),
  model: () => ({ modelId: MODEL, elements: c.confirmedModel()?.elements ?? {} }),
});

beforeAll(async () => {
  host = await InMemoryBranchHost.start(START);
  const write = attach(host.main.hub, avery, "delta-author", { modelId: MODEL });
  writer = write.client;
  await settle();
  const post = async (command: Command) => {
    const sent = writer.submit(command);
    if (!sent.ok) throw new Error(JSON.stringify(sent.error));
    await settle();
    if (write.outcomes.at(-1)?.status !== "committed") throw new Error(JSON.stringify(write.outcomes.at(-1)));
  };
  const save = async (name: string) => expectAnswer(await writer.request({ type: "version_save", name }), "version_saved").version;
  await post({ type: "create_level", levelId: "level", name: "Ground", elevationMm: 0 });
  await post(wall("w-kept", 0));
  await post(wall("w-gone", 3000));
  first = await save("Issue 1");
  atFirst = await host.main.sequencer.head();
  await post(wall("w-new", 6000, 6000));
  await post({ type: "delete_elements", ids: ["w-gone"], policy: "refuse" });
  second = await save("Issue 2");
  atSecond = await host.main.sequencer.head();
  // Edited after the second version: the read still measures Issue 2 as saved.
  await post({ type: "move_line_end", elementId: "w-new", end: "end", to: { x: 9000, y: 6000 } });
  client = attach(host.main.hub, jordan, "delta-reader", { canWrite: false, modelId: MODEL }).client;
  await settle();
});

afterAll(() => { client?.dispose(); writer?.dispose(); });

it("measures the change between two saved versions by id or exact name, as the full models would", async () => {
  const request = jest.spyOn(client, "request");
  const headBefore = await host.main.store.head();
  const versionsBefore = await host.registry.versions(MODEL);
  try {
    const read = await readSavedVersionDelta(readerOf(client), { from: first.versionId, to: "Issue 2" });
    if ("refused" in read) throw new Error(read.refused);
    const changed = ["w-gone", "w-new"];
    const expected = quantityDeltasBetween(atFirst.elements, atSecond.elements, changed, { explain: true });
    expect(read).toEqual({
      modelId: MODEL,
      from: { versionId: first.versionId, name: "Issue 1", revision: first.revision },
      to: { versionId: second.versionId, name: "Issue 2", revision: second.revision },
      changedCount: 2,
      lines: expected,
      digest: deltaDigest(expected),
    });
    expect(read.lines.length).toBeGreaterThan(0);
    expect(read.lines.flatMap((l) => l.contributors?.map((c) => c.elementId) ?? []).sort()).toEqual(changed);
    const kinds = request.mock.calls.map(([m]) => m.type);
    expect(new Set(kinds)).toEqual(new Set(["version_list", "changed_between", "state_at"]));
    expect(await host.main.store.head()).toEqual(headBefore);
    expect(await host.registry.versions(MODEL)).toEqual(versionsBefore);
  } finally { request.mockRestore(); }
});

it("returns no lines for the same version and refuses a backwards or unknown pair", async () => {
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 1", to: first.versionId })).toMatchObject({ changedCount: 0, lines: [], digest: deltaDigest([]) });
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 2", to: "Issue 1" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.backwards("Issue 2", "Issue 1") });
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 1", to: "v44" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.unnamed("v44") });
});

/** A server that answers from a fixed version list, for the refusals a real one can't reach. */
function stub(versions: readonly SavedVersion[], changed: readonly string[] = []): SavedVersionDeltaReader {
  return {
    model: () => ({ modelId: MODEL, elements: {} }),
    request: async (m: BranchRequest): Promise<BranchServerMessage> => {
      if (m.type === "version_list") return { type: "versions", requestId: "r", head: 10, versions };
      if (m.type === "changed_between") return { type: "changed_between_result", requestId: "r", ids: changed, truncated: false };
      throw new Error(`unexpected ${m.type}`);
    },
  };
}
const version = (versionId: string, name: string, revision: number, modelId = MODEL): SavedVersion => ({ versionId, modelId, revision, name, savedBy: "Avery", savedAt: "2026-12-25T00:00:00.000Z" });

it("refuses another model's version, a shared name and a range past the server's limit", async () => {
  const other = version("v-other", "Theirs", 2, "someone-elses-model");
  expect(await readSavedVersionDelta(stub([version("v1", "A", 1), other]), { from: "v1", to: "v-other" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.otherModel("v-other") });
  expect(await readSavedVersionDelta(stub([version("v1", "Same", 1), version("v2", "Same", 2)]), { from: "Same", to: "v2" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.ambiguous("Same", 2) });
  expect(await readSavedVersionDelta(stub([version("v1", "A", 1), version("v9", "B", 11)]), { from: "v1", to: "v9" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.unsaved("v9", 10) });
  const many = Array.from({ length: QUANTITY_DELTA_MAX_CHANGED + 1 }, (_, i) => `e${i}`);
  const tooMany = await readSavedVersionDelta(stub([version("v1", "A", 1), version("v2", "B", 2)], many), { from: "v1", to: "v2" });
  expect(tooMany).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.tooMany(many.length) });
  expect("refused" in tooMany && tooMany.refused).toContain("20,000");
});
