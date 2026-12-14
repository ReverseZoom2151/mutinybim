/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { ACadVersion, BlockRecord, CadDictionary, CadDocument, DwgWriter, DxfWriter, ImageDefinition, ImageDefinitionCollection, Insert, Layout, Line, ProxyEntity, RasterImage, TableEntity, TableEntityColumn, TableEntityRow, TextEntity, TextStyle, XY, XYZ } from "@node-projects/acad-ts";
import { parseCadFile } from "@permitzip/bim-cad";
import { asRevision, DEFAULT_SETTINGS, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => encode(JSON.stringify(value));
function digest(data: Uint8Array, alg = "sha384") { return alg + ":" + createHash(alg).update(data).digest("hex"); }

function drawing(format: "dxf" | "dwg", declarations: readonly string[] = [], rasterPaths: readonly string[] = [], annotate?: (doc: CadDocument) => void) {
  const doc = new CadDocument(annotate ? ACadVersion.AC1032 : ACadVersion.AC1018);
  annotate?.(doc);
  declarations.forEach((value, i) => {
    const external = new BlockRecord("External" + String(i), value, i % 2 !== 0);
    doc.blockRecords?.add(external);
    doc.entities?.add(new Insert(external));
  });
  if (rasterPaths.length) {
    const images = new CadDictionary(CadDictionary.acadImageDict);
    doc.rootDictionary?.add(images);
    doc.imageDefinitions = new ImageDefinitionCollection(images);
    doc.updateCollections(true, true);
  }
  rasterPaths.forEach((value, i) => {
    const definition = new ImageDefinition("ExternalRaster" + String(i));
    definition.fileName = value;
    // The metadata flag must not stand in for proof from real image bytes.
    definition.isLoaded = true;
    definition.size = new XY(1, 1);
    doc.imageDefinitions?.add(definition);
    const raster = new RasterImage(definition);
    raster.size = new XY(1, 1);
    raster.clipBoundaryVertices = [new XY(0, 0), new XY(1, 1)];
    doc.entities?.add(raster);
  });
  if (rasterPaths.length) {
    const style = new TextStyle("ReviewOnly");
    style.filename = "fonts/field.shx";
    doc.textStyles?.add(style);
    const layout = new Layout("Archive");
    layout.associatedBlock = doc.paperSpace!;
    layout.styleSheet = "plot/sheet.ctb";
    doc.layouts?.add(layout);
  }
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

const rasterBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+V0AAAAASUVORK5CYII=", "base64");

// Node is the real CLI runtime for the PDF.js ESM files. Supply a closed I/O table
// in the child so the real readers can run without access to declared asset paths.
const assetReviewProcess = `
import { register } from "tsx/esm/api";
import { readFileSync } from "node:fs";
register();
const { runMutiny } = await import("./packages/bim-cli/src/cli.ts");
const results = [];
for (const { args, input } of JSON.parse(readFileSync(0, "utf8"))) {
  const paths = new Map(input);
  const reads = [];
  let stdout = "", stderr = "";
  const exit = await runMutiny(args, {
    readFile: async () => { throw new Error("Unexpected read"); },
    readFileIfExists: async (name) => {
      reads.push(name);
      if (!paths.has(name)) throw new Error("Attempt to read a declared target");
      return Buffer.from(paths.get(name), "base64");
    },
    writeFile: async () => { throw new Error("Unexpected write"); },
    stdout: (out) => { stdout += out; }, stderr: (out) => { stderr += out; }, repoRoot: ".",
  });
  results.push({ exit, stdout, stderr, reads });
}
await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(results) + "\\n", (error) => error ? reject(error) : resolve()));
process.exit();`;

type AssetFixture = { readonly args: readonly string[]; readonly input: readonly (readonly [string, string])[] };
function reviewAssets(...fixtures: AssetFixture[]) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", assetReviewProcess], {
    cwd: path.resolve(__dirname, "../../.."), encoding: "utf8", timeout: 50000, input: JSON.stringify(fixtures),
  });
  if (child.status !== 0 || child.error) throw new Error(child.stderr || String(child.error));
  const results: { exit: number; stdout: string; stderr: string; reads: string[] }[] = JSON.parse(child.stdout.trim().split("\n").at(-1)!);
  expect(results).toHaveLength(fixtures.length);
  return results.map(({ exit, stdout, stderr, reads }, i) => {
    expect(reads).toEqual(fixtures[i]!.input.map(([file]) => file));
    return { exit, stdout, stderr, output: stdout && fixtures[i]!.args.includes("--json") ? JSON.parse(stdout) : undefined };
  });
}

async function setupAssets(options: { readonly child?: Uint8Array; readonly missingLeaf?: Uint8Array; readonly imagePath?: string; readonly page?: number; readonly textOnly?: boolean; readonly pinRaster?: Uint8Array; readonly format?: "dxf" | "dwg" } = {}) {
  const childName = "refs/child." + (options.format ?? "dxf");
  const root = drawing("dxf", [childName]);
  const child = options.child ?? drawing(options.format ?? "dxf", [], [options.imagePath ?? "../images/approved.png"]);
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const second = pdf.addPage([600, 800]);
  if (options.textOnly) second.drawText("Sheet text without vector drawing geometry", { x: 10, y: 30 });
  else second.drawLine({ start: { x: 10, y: 30 }, end: { x: 200, y: 90 } });
  const pdfBytes = await pdf.save();
  const model = commit(place(floor, "plan", root), { type: "place_underlay", underlayId: "print", levelId: "L1",
    source: { format: "pdf", provider: "local.cad", ref: "not-an-input.pdf", name: "fallback.pdf", page: options.page ?? 2, sourceFileDigest: payloadDigest(pdfBytes) } });
  const modelBytes = encode(modelFileText(model));
  const pins = (entries: Readonly<Record<string, Uint8Array>>) => Object.entries(entries).map(([slot, data], i) => ({ slot, bytes: data.length, digest: digest(data, i % 2 ? "sha512" : "sha256") }));
  const copies = (entries: Readonly<Record<string, Uint8Array>>) => json({ copies: Object.entries(entries).map(([slot, data]) => ({
    slot, provenance: "retained", base64: Buffer.from(data).toString("base64"),
  })) });
  const drawings = { "plan.dxf": root, [childName]: child };
  const assetPins = { "images/approved.png": options.pinRaster ?? rasterBytes, "prints/print.pdf": pdfBytes };
  const manifest = json({ format: "mutiny-native-drawing-xref-manifest/v1", snapshotDigest: digest(modelBytes), underlayId: "plan", rootSlot: "plan.dxf", slots: pins(options.missingLeaf ? { ...drawings, "refs/details/missing.dxf": options.missingLeaf } : drawings) });
  const manifestDigest = digest(manifest);
  return (settings: { readonly missingRaster?: boolean; readonly raster?: Uint8Array; readonly badPdf?: boolean;
      readonly missingChild?: boolean; readonly alteredAssetManifest?: boolean; readonly wrongDrawingManifest?: boolean } = {}): AssetFixture => {
    const assets = json({ format: "mutiny-native-drawing-asset-manifest/v1", drawingManifestDigest: settings.wrongDrawingManifest ? digest(encode("another")) : manifestDigest,
      slots: pins(assetPins), fallbackPdf: { slot: "prints/print.pdf", underlayId: "print" } });
    const supplied = { ...(settings.missingRaster ? {} : { "images/approved.png": settings.raster ?? assetPins["images/approved.png"] }),
      "prints/print.pdf": settings.badPdf ? new Uint8Array(pdfBytes.length) : pdfBytes };
    const inputs = new Map<string, Uint8Array>([["read.model.json", modelBytes], ["xrefs.json", manifest],
      ["drawings.json", copies(settings.missingChild ? { "plan.dxf": root } : drawings)], ["assets.json", assets], ["bytes.json", copies(supplied)]]);
    const args = ["review", "drawing-dependencies", "read.model.json", "--manifest", "xrefs.json", "--manifest-digest", manifestDigest,
      "--copies", "drawings.json", "--assets", "assets.json", "--assets-digest", digest(settings.alteredAssetManifest ? encode("other bytes") : assets), "--asset-copies", "bytes.json", "--json"];
    return { args, input: [...inputs].map(([key, data]) => [key, Buffer.from(data).toString("base64")]) };
  };
}

it.each(["dxf", "dwg"] as const)("reopens a named raster's exact PNG bytes from retained native %s, without rendering it or loading styles", async (format) => {
  const fixture = (await setupAssets({ format }))();
  const [first, repeat] = reviewAssets(fixture, fixture);
  expect(first).toMatchObject({ exit: 0, output: {
    format: "mutiny-native-drawing-dependency-review/v1", rasterStatus: "verified_declared_png_bytes", xrefs: { status: "complete" },
    declarations: expect.arrayContaining([
      { kind: "raster_image", drawing: "refs/child." + format, slot: "images/approved.png", state: "original_bytes_verified_not_loaded",
        bytes: rasterBytes.length, copy: "retained", digest: digest(rasterBytes, "sha256") },
      { kind: "font", drawing: "refs/child." + format, slot: "refs/fonts/field.shx", state: "declared_not_loaded", supply: "not_supplied_to_review" },
      { kind: "plot_style", drawing: "refs/child." + format, slot: "refs/plot/sheet.ctb", state: "declared_not_loaded", supply: "not_supplied_to_review" },
    ]),
    fallback: { state: "separately_reopened_vector_page", slot: "prints/print.pdf", page: 2, pageCount: 2, vectorSegments: 1, underlayId: "print" },
    fallbackSatisfiesCad: false, assetsLoaded: false, modelChanged: false, followedExternalPaths: false, unusedAssetPins: [],
  } });
  expect(repeat!.stdout).toBe(first!.stdout);
}, 60000);

function annotatedChild() {
  return drawing("dwg", ["details/missing.dxf"], ["../images/approved.png"], (doc) => {
    const { entities, blockRecords } = doc;
    if (!entities || !blockRecords) throw new Error("Missing drawing tables");
    // An exploded schedule is ordinary linework and text, even beside a native table.
    for (const [x1, y1, x2, y2] of [[0, 0, 60, 0], [0, 10, 60, 10], [0, 0, 0, 10], [30, 0, 30, 10], [60, 0, 60, 10]] as const) {
      const line = new Line();
      line.startPoint = new XYZ(x1, y1, 0);
      line.endPoint = new XYZ(x2, y2, 0);
      entities.add(line);
    }
    for (const [x, value] of [[2, "AREA"], [32, "31"]] as const) {
      const label = new TextEntity();
      label.insertPoint = new XYZ(x, 2, 0);
      label.value = value;
      label.height = 3;
      entities.add(label);
    }
    const graphics = new BlockRecord("*T1");
    blockRecords.add(graphics);
    const heading = new TextEntity();
    heading.value = "ROOM NAMES";
    heading.height = 3;
    heading.insertPoint = new XYZ(0, 20, 0);
    graphics.entities.add(heading);
    const table = new TableEntity(graphics);
    table.columns.push(new TableEntityColumn());
    table.rows.push(new TableEntityRow());
    entities.add(table);
    entities.add(new ProxyEntity());
  });
}

it("keeps exploded labels, table graphics and an unread proxy separate from a missing nested Xref on the same retained DWG", async () => {
  const child = annotatedChild();
  const fixture = (await setupAssets({ format: "dwg", child, missingLeaf: drawing("dxf") }))();
  const parsed = parseCadFile(child, { format: "dwg" });
  expect(parsed.vectors.texts?.map((row) => row.text)).toEqual(["AREA", "31", "ROOM NAMES"]);
  expect(parsed.vectors.segments).toHaveLength(5);
  expect(parsed.annotationCoverage).toEqual(expect.arrayContaining([
    { kind: "label", status: "label-only", occurrences: 3, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
    { kind: "table", status: "block-graphics-only", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
    { kind: "proxy", status: "not-read", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
  ]));
  expect(parsed.warnings).toEqual(expect.arrayContaining([
    expect.stringMatching(/did not read 1 proxy object.*handle/),
    expect.stringMatching(/showed block graphics for 1 table.*did not read the table cells/),
  ]));
  const [review, plain] = reviewAssets(fixture, { ...fixture, args: fixture.args.filter((flag) => flag !== "--json") });
  expect(plain?.exit).toBe(1);
  expect(plain?.stdout).toContain("refs/details/missing.dxf: copy missing");
  expect(plain?.stdout).toContain("refs/fonts/field.shx (font): declared not loaded (not supplied to this review)");
  expect(review).toMatchObject({ exit: 1, output: {
    xrefs: { status: "incomplete", drawings: expect.arrayContaining([
      expect.objectContaining({ slot: "refs/child.dwg", contentDigest: digest(child), state: "reopened" }),
      expect.objectContaining({ slot: "refs/details/missing.dxf", state: "copy_missing" }),
    ]) },
    declarations: expect.arrayContaining([
      { kind: "font", drawing: "refs/child.dwg", slot: "refs/fonts/field.shx", state: "declared_not_loaded", supply: "not_supplied_to_review" },
    ]),
    fallback: { state: "separately_reopened_vector_page", page: 2 },
    fallbackSatisfiesCad: false, assetsLoaded: false, followedExternalPaths: false, modelChanged: false,
  } });
}, 60000);

it("keeps missing and substituted raster copies incomplete even when the independent vector page reopens", async () => {
  const fixture = await setupAssets();
  const bad = Buffer.from(rasterBytes);
  bad[bad.length - 1] = 3;
  const [missing, wrong, missingChild, wrongPdf, wrongManifestDigest, wrongBinding] = reviewAssets(fixture({ missingRaster: true }), fixture({ raster: bad }),
    fixture({ missingChild: true }), fixture({ badPdf: true }), fixture({ alteredAssetManifest: true }), fixture({ wrongDrawingManifest: true }));
  for (const [result, state] of [[missing, "copy_missing"], [wrong, "bytes_differ"]] as const) {
    expect(result).toMatchObject({ exit: 1, output: { rasterStatus: "incomplete",
      declarations: expect.arrayContaining([expect.objectContaining({ kind: "raster_image", state })]),
      fallback: { state: "separately_reopened_vector_page" }, fallbackSatisfiesCad: false,
    } });
  }
  expect(missingChild).toMatchObject({ exit: 1, output: { rasterStatus: "incomplete", xrefs: { status: "incomplete" },
    unusedAssetPins: ["images/approved.png"], fallback: { state: "separately_reopened_vector_page" },
  } });
  expect(wrongPdf).toMatchObject({ exit: 1, output: { rasterStatus: "verified_declared_png_bytes", fallback: { state: "bytes_differ" } } });
  expect(wrongManifestDigest).toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("independently supplied digest") });
  expect(wrongBinding).toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("bound to this exact Xref manifest") });
}, 60000);

it("rejects unsafe names, unrelated lookalikes, non-PNG bytes and empty or missing PDF pages explicitly", async () => {
  const options = [{ imagePath: "\\\\untrusted\\secret.png" }, { imagePath: "other/approved.png" }, { imagePath: "image.jpg" },
    { pinRaster: encode("not an image") }, { page: 3 }, { textOnly: true }];
  const [unsafe, lookalike, jpeg, invalid, missing, empty] = reviewAssets(...await Promise.all(options.map(async (option) => (await setupAssets(option))())));
  expect(unsafe).toMatchObject({ exit: 1, output: { declarations: expect.arrayContaining([
    { drawing: "refs/child.dxf", kind: "raster_image", state: "unusable_declaration" },
  ]) } });
  expect(unsafe!.stdout).not.toMatch(/untrusted|secret/);
  for (const [result, state] of [[lookalike, "not_pinned"], [jpeg, "unsupported_file_type"]]) {
    expect(result).toMatchObject({ exit: 1, output: { rasterStatus: "incomplete",
      declarations: expect.arrayContaining([expect.objectContaining({ kind: "raster_image", state })]), unusedAssetPins: ["images/approved.png"],
    } });
  }
  expect(invalid).toMatchObject({ exit: 1, output: { rasterStatus: "incomplete",
    declarations: expect.arrayContaining([expect.objectContaining({ kind: "raster_image", state: "not_png_header" })]),
  } });
  for (const result of [missing, empty]) {
    expect(result).toMatchObject({ exit: 1, output: { rasterStatus: "verified_declared_png_bytes",
      fallback: { state: "pinned_vector_page_unavailable" },
    } });
  }
}, 60000);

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
