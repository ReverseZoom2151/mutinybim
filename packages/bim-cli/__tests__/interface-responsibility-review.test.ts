/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const bytes = (text: string) => new TextEncoder().encode(text);
const L1 = asElementId("L1");
function doCommand(model: ModelState, cmd: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
function modelSetup() {
  let model: ModelState = { modelId: "native-interface", revision: asRevision(0),
    elements: { L1: { id: L1, version: 1, authoredRev: {}, kind: "level", elevationMm: 0, name: "Ground" } }, connections: [], settings: DEFAULT_SETTINGS };
  model = doCommand(model, { type: "create_zone", zoneId: "work-zone", name: "Technical zone", purpose: "thermal", spaceIds: [] });
  const createWall = (id: string, y: number) => ({ type: "create_element", elementId: id, kind: "wall", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y }, end: { x: 4000, y } } }) as const;
  model = doCommand(model, createWall("host-wall", 0));
  model = doCommand(model, createWall("other-wall", 8000));
  model = doCommand(model, { type: "create_element", elementId: "adjacent-support", kind: "column", levelId: "L1",
    placement: { kind: "point", position: { x: 4200, y: 1200 } }, size: { widthMm: 300, depthMm: 300, heightMm: 4500 } });
  return doCommand(model, { type: "create_hosted", elementId: "interface-door", kind: "opening", openingType: "door", hostId: "host-wall", s: 1500, side: 1, size: { widthMm: 900 } });
}

it("keeps exact per-role source evidence and the native interface separate from an unresolved responsibility", async () => {
  const model = modelSetup();
  const input = bytes("Synthetic equipment boundary note\n");
  const choice = {
    schema: "interface-responsibility-selection/v1", modelId: model.modelId, zoneId: "work-zone", interfaceId: "interface-door", relatedIds: ["adjacent-support"],
    parties: [{ id: "supplier", label: "System supplier" }, { id: "owner", label: "Owner team" }],
    roles: [{ role: "supply", candidates: ["supplier", "owner"], nomination: { partyId: "supplier", sourceId: "scope-note" } },
      { role: "design", candidates: ["supplier", "owner"] }],
    deliverables: [{ id: "scope-note", label: "Boundary note", sourceDigest: `sha512:${createHash("sha512").update(input).digest("hex")}` },
      { id: "reactions", label: "Interface reactions" }],
  };
  async function invoke(current = model, selection = choice, receipt?: string, source: Uint8Array | null = input) {
    let stdout = "", stderr = "";
    const reads: string[] = [];
    const disk = new Map<string, Uint8Array | null>([["interface.model.json", bytes(modelFileText(current))],
      ["selection.json", bytes(JSON.stringify(selection))], ["scope.txt", source]]);
    const code = await runMutiny(["interface-review", "interface.model.json", "--selection", "selection.json", "scope-note", "scope.txt",
      ...(receipt === undefined ? [] : ["--receipt", receipt]), "--json"], {
      repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
      readFileIfExists: async (name) => { reads.push(name); return disk.get(name) ?? null; },
      writeFile: async () => { throw new Error("The review cannot edit model or source files"); },
      stdout: (value) => { stdout += value; }, stderr: (value) => { stderr += value; },
    });
    return { code, review: stdout ? JSON.parse(stdout) : null, stderr, reads };
  }
  const draft = await invoke();
  expect(draft.code).toBe(0);
  expect(draft.review?.roles[0]).toMatchObject({ standing: "needs_review", reviewedParty: null });
  const pin = draft.review.basisDigest;
  expect(pin).toMatch(/^sha512:[0-9a-f]{128}$/);
  const exact = await invoke(model, choice, pin);
  expect(exact).toMatchObject({ code: 0, review: { review: "matches_review" } });
  expect(exact.review.records.map((record: { id: string }) => record.id)).toEqual(["adjacent-support", "host-wall", "interface-door", "work-zone"]);
  expect(exact.review.records[0]).toMatchObject({ kind: "column" });
  expect(exact.review.roles).toMatchObject([{ role: "supply", standing: "matches_reviewed_nomination", reviewedParty: { id: "supplier" } },
    { role: "design", standing: "unresolved", reviewedParty: null, candidates: [{ id: "supplier" }, { id: "owner" }] },
    { role: "install", standing: "unresolved" }, { role: "verify", standing: "unresolved" }]);
  expect(exact.review.deliverables[1]).toMatchObject({ id: "reactions", state: "missing" });
  const moved = (id: string) => doCommand(model, { type: "move_wall", wallId: id, delta: { x: 25, y: 0 }, disjoin: true });
  expect(await invoke(moved("other-wall"), choice, pin)).toMatchObject({ code: 0, review: { review: "matches_review" } });
  const shifted = await invoke(moved("host-wall"), choice, pin);
  expect(shifted).toMatchObject({ code: 1, review: { review: "review_stale" } });
  expect(shifted.review.roles[0].reviewedParty).toBeNull();
  const reassigned = await invoke(model, { ...choice, roles: [{ ...choice.roles[0]!, nomination: { partyId: "owner", sourceId: "scope-note" } }] }, pin);
  expect(reassigned).toMatchObject({ code: 1, review: { review: "review_stale" } });
  expect(reassigned.review.roles[0].reviewedParty).toBeNull();
  const missing = await invoke(model, choice, pin, null);
  expect(missing.code).toBe(1);
  expect(missing.review.roles[0].reviewedParty).toBeNull();
  const changed = await invoke(model, choice, pin, bytes("Different boundary note"));
  expect(changed.code).toBe(1);
  expect(changed.review.deliverables[0].state).toBe("different_bytes");
  expect(changed.review.roles[0].reviewedParty).toBeNull();
  expect(exact.reads).toEqual(["selection.json", "interface.model.json", "scope.txt"]);
});
