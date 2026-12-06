/**
 * @jest-environment node
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exportDxf } from "@permitzip/bim-cad";
import { exportIfc } from "@permitzip/bim-ifc";
import { exportLandXmlPipeNetworks, IMPORT_LANDXML_SURFACES } from "@permitzip/bim-pack-civil";
import { twoLevels } from "../../packages/bim-kernel/__tests__/a13a-fixtures";
import { artifactNames, civilExchangeReceipt, type ExchangeArtifacts, type ExchangeSelection } from "./receipt";

const utf8 = (text: string) => new TextEncoder().encode(text);
const retxt = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const syntheticSurface = (name: string, a: number, b: number) => `<Surface name="${name}"><Definition surfType="TIN">
  <Pnts><P id="1">10 100 ${a}</P><P id="2">10 104 ${b}</P><P id="3">12 104 ${b}</P><P id="4">12 100 ${a}</P></Pnts>
  <Faces><F>1 2 3</F><F>1 3 4</F><F i="1">1 2 4</F></Faces></Definition></Surface>`;
const LANDXML = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
  ${syntheticSurface("Existing Grade", 1, 3)}${syntheticSurface("Proposed Grade", 2, 2)}
</Surfaces></LandXML>`;

function fixture(): { artifacts: ExchangeArtifacts; selection: ExchangeSelection } {
  const m = twoLevels("synthetic-exchange");
  m.ok({ type: IMPORT_LANDXML_SURFACES, landXml: LANDXML, levelId: "L1" } as never);
  const model = m.head;
  const cad = exportDxf(model, { kind: "model" }, { unit: "m", centerAtOrigin: false });
  const ifc = exportIfc({ model, project: { id: "synthetic-exchange", name: "Synthetic terrain exchange" }, timeStamp: "2026-01-01T00:00:00Z" });
  function choose(name: string, nativeId: string) {
    const ifcGlobalId = ifc.report.globalIds[nativeId];
    if (!ifcGlobalId) throw new Error(`Fixture terrain ${nativeId} did not export.`);
    return { sourceName: name, returnedName: name, nativeId, ifcGlobalId };
  }
  return {
    artifacts: {
      sourceLandXml: { bytes: utf8(LANDXML) },
      nativeModel: { bytes: utf8(JSON.stringify(model)) },
      returnedLandXml: { bytes: utf8(exportLandXmlPipeNetworks(model.elements, { linearUnit: "meter" }).xml) },
      cad: { bytes: cad.bytes },
      ifc: { bytes: ifc.bytes },
    },
    selection: { existing: choose("Existing Grade", "gs-existing-grade"), proposed: choose("Proposed Grade", "gs-proposed-grade"), cadFormat: "dxf" },
  };
}

it("reports the retained artifact bytes, native conversion and independent IFC/CAD observations without crossing quantity claims", () => {
  const { artifacts, selection } = fixture();
  const receipt = civilExchangeReceipt(artifacts, selection);
  expect(receipt.surfaces).toHaveLength(2);
  for (const row of receipt.surfaces) {
    expect(row).toMatchObject({ sourceToNative: "same_quantized_mesh", nativeToReturned: "same_quantized_mesh",
      ifcObservation: { occurrenceCount: 1, terrainRecordObserved: true, representationReferenceObserved: true, readback: "stays_linked" } });
  }
  expect(receipt.surfaces[0]?.nativeTerrain.measurements).toMatchObject({ centroidMm: { x: 102_000, y: 11_000 }, minElevationMm: 1000, maxElevationMm: 3000 });
  expect(receipt.landXml.sourceNotes).toEqual(expect.arrayContaining([expect.stringContaining('skipped 1 invisible face (i="1")')]));
  expect(receipt.cad).toMatchObject({ format: "dxf", readerUnit: "m", frame: "drawing_local_unregistered", has3dVectors: true,
    nativeTerrainReadback: "not_supported_by_vector_underlay_reader" });
  expect(receipt.ifc).toMatchObject({ danglingReferenceCount: 0, candidateRecordsLanded: false, coordinateRegistration: "not_verified" });
  expect(receipt.nativeDerivedCutFill).toMatchObject({ state: "computed_from_native_overlap_only", unit: "m3", cut: expect.closeTo(2, 10), fill: expect.closeTo(2, 10), net: 0,
    areaUnit: "m2", overlapArea: 8, existingArea: 8, proposedArea: 8 });
  expect(receipt.retainedArtifacts["ifc"]).toMatchObject({
    bytes: artifacts.ifc.bytes.byteLength, digest: `sha384:${createHash("sha384").update(artifacts.ifc.bytes).digest("hex")}`, suppliedDigestMatched: null,
  });
});

it("catches a topology change with identical mesh bounds and rejects mismatched pins and selections", () => {
  const { artifacts, selection } = fixture();
  const exportedText = retxt(artifacts.returnedLandXml.bytes);
  expect(exportedText).toContain("<F>1 2 3</F>");
  // Change only the diagonal. Counts, vertices, bounds and surface plane still match.
  const modified = exportedText.replace("<F>1 2 3</F>", "<F>1 2 4</F>").replace("<F>1 3 4</F>", "<F>2 3 4</F>");
  expect(modified).not.toBe(exportedText);
  const changed = civilExchangeReceipt({ ...artifacts, returnedLandXml: { bytes: utf8(modified) } }, selection);
  expect(changed.surfaces[0]).toMatchObject({ sourceToNative: "same_quantized_mesh", nativeToReturned: "different_quantized_mesh" });
  expect(changed.surfaces[1]?.nativeToReturned).toBe("same_quantized_mesh");
  expect(changed.surfaces[0]?.returnedOutput.measurements).toEqual(changed.surfaces[0]?.nativeTerrain.measurements);
  const pin = `sha256:${createHash("sha256").update(artifacts.returnedLandXml.bytes).digest("hex")}`;
  expect(() => civilExchangeReceipt({ ...artifacts, returnedLandXml: { bytes: utf8(modified), expectedDigest: pin } }, selection)).toThrow("does not match");
  expect(() => civilExchangeReceipt(artifacts, { ...selection, cadFormat: "dwg" })).toThrow("CAD format");
  expect(() => civilExchangeReceipt(artifacts, { ...selection, existing: { ...selection.existing, sourceName: "Wrong name" } })).toThrow("exactly one surface");
  const nonTin = LANDXML.replace('surfType="TIN"', 'surfType="GRID"');
  expect(() => civilExchangeReceipt({ ...artifacts, sourceLandXml: { bytes: utf8(nonTin) } }, selection)).toThrow("no TIN definition");
  const wrongGuid = civilExchangeReceipt(artifacts, { ...selection, existing: { ...selection.existing, ifcGlobalId: "0000000000000000000000" } });
  expect(wrongGuid.surfaces[0]?.ifcObservation).toMatchObject({ occurrenceCount: 0, terrainRecordObserved: false,
    representationReferenceObserved: false, readback: "terrain_not_observed" });
});

it("reads exact on-disk files through the offline CLI and keeps legacy and stronger pins explicit", () => {
  const { artifacts, selection } = fixture();
  const dir = mkdtempSync(join(tmpdir(), "mutiny-civil-exchange-"));
  try {
    const entries = Object.fromEntries(artifactNames.map((name) => {
      const path = `${name}.bytes`;
      const algorithm = name === "ifc" ? "sha512" : name === "nativeModel" ? "sha384" : "sha256";
      const { bytes } = artifacts[name];
      writeFileSync(join(dir, path), bytes);
      return [name, { path, expectedDigest: `${algorithm}:${createHash(algorithm).update(bytes).digest("hex")}` }];
    }));
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ artifacts: entries, selection }));
    const stdout = execFileSync(process.execPath, ["--import", "tsx", "tools/civil-exchange/cli.ts", manifest],
      { cwd: resolve(__dirname, "../.."), encoding: "utf8", timeout: 30_000 });
    const receipt = JSON.parse(stdout);
    expect(receipt.retainedArtifacts.ifc.suppliedDigestMatched).toBe(entries["ifc"]?.expectedDigest);
    expect(receipt.retainedArtifacts.cad.suppliedDigestMatched).toBe(entries["cad"]?.expectedDigest);
    expect(receipt.retainedArtifacts.nativeModel.suppliedDigestMatched).toBe(entries["nativeModel"]?.expectedDigest);
    expect(receipt.surfaces[0]?.ifcObservation.readback).toBe("stays_linked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 35_000);
