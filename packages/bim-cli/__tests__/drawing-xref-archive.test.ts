/** @jest-environment node */
import { createHash } from "node:crypto";
import { ACadVersion, BlockRecord, CadDocument, DwgWriter, DxfWriter, Insert } from "@node-projects/acad-ts";
import { asRevision, DEFAULT_SETTINGS, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => encode(JSON.stringify(value));
function digest(data: Uint8Array, alg = "sha384") { return alg + ":" + createHash(alg).update(data).digest("hex"); }

function drawing(format: "dxf" | "dwg", declarations: readonly string[] = []) {
  const doc = new CadDocument(ACadVersion.AC1018);
  declarations.forEach((value, i) => {
    const external = new BlockRecord("External" + String(i), value, i % 2 !== 0);
    doc.blockRecords?.add(external);
    doc.entities?.add(new Insert(external));
  });
  if (format === "dwg") return Buffer.from(DwgWriter.writeToBuffer(doc));
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
  return Buffer.from(chunks.join(""));
}

function commit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}

const empty: ModelState = { modelId: "xref-archive", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const floor = commit(empty, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 });
function place(model: ModelState, id: string, root: Uint8Array) {
  return commit(model, { type: "place_underlay", underlayId: id, levelId: "L1",
    source: { format: "dxf", provider: "local.cad", ref: "never-open-this-original.dxf", name: "archived.dxf", sourceFileDigest: payloadDigest(root) } });
}

function setup(model: ModelState, underlayId: string, pinned: Readonly<Record<string, Uint8Array>>) {
  const snapshot = encode(modelFileText(model));
  const manifest = json({ format: "mutiny-native-drawing-xref-manifest/v1", snapshotDigest: digest(snapshot, "sha512"), underlayId, rootSlot: "plan.dxf",
    slots: Object.entries(pinned).map(([slot, data], i) => ({ slot, bytes: data.length, digest: digest(data, i % 2 ? "sha512" : "sha256") })) });
  const manifestDigest = digest(manifest);
  return {
    async run(provided = pinned, alternate = "", overrides: { manifest?: Uint8Array; snapshot?: Uint8Array; manifestDigest?: string; blobs?: Uint8Array; aliases?: Readonly<Record<string, string>> } = {}) {
      const copies = json({ copies: Object.entries(provided).map(([slot, data]) => ({
        slot, provenance: slot === alternate ? "alternate" : "retained", ...(overrides.aliases?.[slot] ? { blobDigest: overrides.aliases[slot] } : { base64: Buffer.from(data).toString("base64") }),
      })) });
      const reads = new Map<string, Uint8Array>([["chosen.model.json", overrides.snapshot ?? snapshot], ["chosen-manifest.json", overrides.manifest ?? manifest], ["chosen-copies.json", copies]]);
      if (overrides.blobs) reads.set("shared.json", overrides.blobs);
      const paths: string[] = [];
      let stdout = "", stderr = "";
      const exit = await runMutiny(["review", "drawing-xrefs", "chosen.model.json", "--manifest", "chosen-manifest.json", "--copies", "chosen-copies.json",
        "--manifest-digest", overrides.manifestDigest ?? manifestDigest, ...(overrides.blobs ? ["--blobs", "shared.json"] : []), "--json"], {
        readFile: async () => { throw new Error("Unexpected read"); },
        readFileIfExists: async (name) => {
          paths.push(name);
          if (!reads.has(name)) throw new Error("The reader followed an unexpected path");
          return reads.get(name)!;
        },
        writeFile: async () => { throw new Error("Unexpected write"); },
        stdout: (out) => { stdout += out; }, stderr: (out) => { stderr += out; }, repoRoot: ".",
      });
      expect(paths).toEqual([...reads.keys()]);
      return { exit, stdout, stderr, output: stdout ? JSON.parse(stdout) : undefined };
    },
  };
}

it("reopens mixed nested drawings at exact retained and later revisions, including an alternate copy", async () => {
  const root = drawing("dxf", ["refs\\structure.dwg"]), child = drawing("dwg", ["../leaf.dxf"]), leaf = drawing("dxf");
  const before = place(floor, "prior-plan", root);
  const nowRoot = drawing("dxf", ["updated.dxf"]);
  const now = place(before, "new-plan", nowRoot);
  const pinned = { "plan.dxf": root, "refs/structure.dwg": child, "leaf.dxf": leaf };
  const old = setup(before, "prior-plan", pinned);
  const first = await old.run(pinned, "refs/structure.dwg");
  expect(first).toMatchObject({ exit: 0, output: {
    status: "complete", revision: before.revision, underlayId: "prior-plan", originalDigest: payloadDigest(root),
    drawings: [{ slot: "plan.dxf", state: "reopened" }, { slot: "refs/structure.dwg", state: "reopened", copy: "alternate" },
      { slot: "leaf.dxf", state: "reopened" }],
    edges: [{ from: "plan.dxf", to: "refs/structure.dwg", state: "listed" }, { from: "refs/structure.dwg", to: "leaf.dxf", state: "listed" }],
    followedExternalPaths: false, geometryFederated: false, modelChanged: false,
  } });
  expect((await old.run(pinned, "refs/structure.dwg")).stdout).toBe(first.stdout);
  expect(await setup(now, "new-plan", { "plan.dxf": nowRoot, "updated.dxf": leaf }).run())
    .toMatchObject({ exit: 0, output: { status: "complete", revision: now.revision, underlayId: "new-plan" } });
  expect(await old.run(pinned, "", { snapshot: encode(modelFileText(now)) }))
    .toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("saved model bytes do not match") });
});

it("keeps omitted, tampered, and independently unpinned references incomplete without basename fallback", async () => {
  const root = drawing("dxf", ["refs/grid.dxf", "different/grid.dxf"]), grid = drawing("dxf");
  const pinned = { "plan.dxf": root, "refs/grid.dxf": grid };
  const old = setup(place(floor, "review", root), "review", pinned);
  expect(await old.run({ "plan.dxf": root })).toMatchObject({ exit: 1, output: {
    status: "incomplete", drawings: [{ state: "reopened" }, { slot: "refs/grid.dxf", state: "copy_missing" }],
    edges: [{ to: "different/grid.dxf", state: "not_listed" }, { to: "refs/grid.dxf", state: "listed" }],
  } });
  const altered = Buffer.from(grid);
  altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
  expect(await old.run({ ...pinned, "refs/grid.dxf": altered }, "refs/grid.dxf")).toMatchObject({ exit: 1, output: {
    drawings: [{ state: "reopened" }, { slot: "refs/grid.dxf", state: "bytes_differ" }],
  } });
});

it("reports cycles, unsupported paths and unreadable bytes without echoing or opening paths", async () => {
  const root = drawing("dxf", ["../outside.dxf", "\\\\untrusted\\private.dwg", "child.dxf", "not-cad.dxf"]);
  const child = drawing("dxf", ["plan.dxf"]);
  const result = await setup(place(floor, "review", root), "review",
    { "plan.dxf": root, "child.dxf": child, "not-cad.dxf": encode("0\nSECTION\n2\nHEADER\n") }).run();
  expect(result).toMatchObject({ exit: 1, output: {
    status: "incomplete",
    edges: [{ from: "plan.dxf", state: "unusable_declaration" }, { from: "plan.dxf", state: "unusable_declaration" },
      { to: "child.dxf", state: "listed" }, { from: "child.dxf", to: "plan.dxf", state: "cycle" },
      { to: "not-cad.dxf", state: "listed" }],
    drawings: [{ state: "reopened" }, { state: "reopened" }, { state: "unreadable_drawing" }],
  } });
  expect(result.stdout).not.toMatch(/untrusted|outside|private/);
});

it("does not accept a replacement original just because a freshly constructed manifest pins it", async () => {
  const root = drawing("dxf"), replacement = drawing("dxf", ["other.dxf"]);
  const archived = setup(place(floor, "original", root), "original", { "plan.dxf": replacement });
  expect(await archived.run()).toMatchObject({ exit: 1, output: { status: "incomplete", drawings: [{ state: "bytes_differ" }] } });
  expect(await archived.run(undefined, "", { manifestDigest: digest(encode("not the pinned manifest")) }))
    .toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("independently supplied digest") });
});

it("reopens the same DWG bytes under distinct paths in two bundles and two revisions without sharing their graphs", async () => {
  const shared = drawing("dwg", ["details\\grid.dxf"]);
  const blob = { digest: digest(shared), base64: shared.toString("base64") };
  const blobs = json({ blobs: [blob] });
  const receipts = new Set<string>();
  for (const bundle of ["architect", "engineer"]) {
    const source = { ...floor, modelId: bundle };
    const plan = (version: string) => {
      const prefix = bundle + "/" + version;
      const a = prefix + "/east/frame.dwg", b = prefix + "/west/structure.dwg";
      const gridA = prefix + "/east/details/grid.dxf", gridB = prefix + "/west/details/grid.dxf";
      const root = drawing("dxf", [a, b]);
      const pins = { "plan.dxf": root, [a]: shared, [gridA]: drawing("dxf"), [gridB]: drawing("dxf"), [b]: shared };
      return { a, b, gridA, gridB, root, pins, aliases: { [a]: blob.digest, [b]: blob.digest } };
    };
    const old = plan("retained"), updated = plan("current");
    const before = place(source, "old-plan", old.root);
    const superseded = commit(before, { type: "delete_underlays", underlayIds: ["old-plan"] });
    const now = place(superseded, "new-plan", updated.root);
    for (const [revision, id, files] of [[before, "old-plan", old], [now, "new-plan", updated]] as const) {
      const { a, b, gridA, gridB, pins, aliases } = files;
      const archive = setup(revision, id, pins);
      const result = await archive.run(pins, b, { aliases, blobs });
      expect(result).toMatchObject({ exit: 0, output: {
        status: "complete", modelId: bundle, revision: revision.revision, underlayId: id,
        originalDigest: payloadDigest(files.root), snapshotDigest: digest(encode(modelFileText(revision)), "sha512"),
        drawings: [{ slot: "plan.dxf" },
          { slot: a, contentDigest: blob.digest, copy: "retained", digest: digest(shared, "sha512") }, { slot: gridA },
          { slot: b, contentDigest: blob.digest, copy: "alternate", digest: digest(shared, "sha256") }, { slot: gridB }],
        edges: [{ from: "plan.dxf", to: a }, { from: a, to: gridA }, { from: "plan.dxf", to: b }, { from: b, to: gridB }],
      } });
      receipts.add(result.output.digest);
      expect((await archive.run(pins, b)).stdout).toEqual(result.stdout);
      const missing = { ...pins };
      delete missing[b];
      expect(await archive.run(missing, b, { aliases, blobs })).toMatchObject({ exit: 1, output: {
        status: "incomplete", drawings: expect.arrayContaining([{ slot: b, state: "copy_missing", digest: digest(shared, "sha256") }]),
        unopenedPins: [gridB],
      } });
      expect(await archive.run(pins, b, { aliases, blobs: json({ blobs: [] }) })).toMatchObject({ exit: 1, output: {
        drawings: expect.arrayContaining([expect.objectContaining({ slot: a, state: "copy_missing" })]),
      } });
      const cycle = { ...pins, [gridA]: drawing("dxf", ["../frame.dwg"]) };
      expect(await setup(revision, id, cycle).run(cycle, b, { aliases, blobs })).toMatchObject({ exit: 1, output: {
        edges: expect.arrayContaining([{ from: gridA, to: a, state: "cycle" }, { from: b, to: gridB, state: "listed" }]),
      } });
    }
  }
  expect(receipts.size).toBe(4);
}, 60_000);

it("checks each shared alias against the selected manifest and rejects ambiguous or corrupt blobs", async () => {
  const part = drawing("dwg"), other = drawing("dwg", ["other.dxf"]);
  const root = drawing("dxf", ["part.dwg", "part.dxf"]);
  const pins = { "plan.dxf": root, "part.dwg": part, "part.dxf": part };
  const archive = setup(place(floor, "plan", root), "plan", pins);
  const blob = { digest: digest(part), base64: part.toString("base64") };
  const aliases = { "part.dwg": blob.digest, "part.dxf": blob.digest };
  const run = (blobs: unknown[]) => archive.run(pins, "", { aliases, blobs: json({ blobs }) });
  expect(await run([blob])).toMatchObject({ exit: 1, output: {
    drawings: [{ state: "reopened" }, { slot: "part.dwg", state: "reopened" }, { slot: "part.dxf", state: "unreadable_drawing" }],
  } });
  expect(await run([blob, blob])).toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("only once") });
  expect(await run([{ ...blob, base64: other.toString("base64") }])).toMatchObject({
    exit: 1, stdout: "", stderr: expect.stringContaining("declared digest"),
  });
  const alternate = { digest: digest(other), base64: other.toString("base64") };
  expect(await archive.run(pins, "", { aliases: { "part.dwg": alternate.digest }, blobs: json({ blobs: [alternate] }) }))
    .toMatchObject({ exit: 1, output: { drawings: expect.arrayContaining([expect.objectContaining({ slot: "part.dwg", state: "bytes_differ" })]) } });
});
