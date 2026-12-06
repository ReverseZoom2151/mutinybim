// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { parseCadFile } from "@permitzip/bim-cad";
import { danglingReferences, isIfcGuid, lengthScale, readIfcSource, readStep } from "@permitzip/bim-ifc";
import { asRevision, CONTENT_DIGEST_RE, DEFAULT_SETTINGS, planIfcImport } from "@permitzip/bim-kernel";
import { cutFillBetween, decodeGradingRecord, GRADING_SURFACE_KIND, gradingSurfaceStats, importLandXml, MAX_TIN_FACES, MAX_TIN_POINTS, type GradingSurface } from "@permitzip/bim-pack-civil";
import { to } from "@permitzip/bim-units";
import { z } from "zod";

export const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
const MAX_OVERLAY_PAIRS = 4_000_000;
/** Report equality at one micrometre resolution, not sub-bin differences. */
const MESH_RESOLUTION_MM = 0.001;
export const artifactNames = ["sourceLandXml", "nativeModel", "returnedLandXml", "cad", "ifc"] as const;
type ArtifactName = (typeof artifactNames)[number];
const identifier = z.string().min(1).max(200);
const target = z.strictObject({
  sourceName: identifier,
  nativeId: identifier,
  returnedName: identifier,
  ifcGlobalId: z.string().refine(isIfcGuid, "Expected an exact IFC GlobalId."),
});
export const exchangeSelectionSchema = z.strictObject({ existing: target, proposed: target, cadFormat: z.enum(["dwg", "dxf"]) });
export type ExchangeSelection = z.input<typeof exchangeSelectionSchema>;
export type ExchangeArtifacts = Readonly<Record<ArtifactName, { readonly bytes: Uint8Array; readonly expectedDigest?: string }>>;
const modelHeader = z.object({ modelId: identifier, revision: z.number().int().nonnegative(), elements: z.record(z.string(), z.unknown()) });

function pin({ bytes, expectedDigest }: ExchangeArtifacts[ArtifactName], name: ArtifactName) {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ARTIFACT_BYTES) throw new Error(`${name} must be 1–${MAX_ARTIFACT_BYTES} bytes.`);
  const digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  if (expectedDigest !== undefined) {
    if (!CONTENT_DIGEST_RE.test(expectedDigest)) throw new Error(`${name} has no supported expected digest.`);
    const algorithm = expectedDigest.slice(0, expectedDigest.indexOf(":"));
    const actual = algorithm === "sha384" ? digest : `${algorithm}:${createHash(algorithm).update(bytes).digest("hex")}`;
    if (expectedDigest !== actual) throw new Error(`${name} does not match the retained artifact digest.`);
  }
  return { bytes: bytes.byteLength, digest, suppliedDigestMatched: expectedDigest ?? null };
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function sourceRead(bytes: Uint8Array, label: string) {
  const parsed = importLandXml(decode(bytes));
  if (parsed.problems.length > 0) throw new Error(`${label}: ${parsed.problems.join(" ")}`);
  return parsed;
}

function namedSurface(rows: readonly GradingSurface[], name: string, label: string): GradingSurface {
  const found = rows.filter((s) => s.name === name);
  if (found.length !== 1 || !found[0]) throw new Error(`${label} must contain exactly one surface named ${name}.`);
  return found[0];
}

function mesh(surface: GradingSurface): string {
  const points = surface.points.map((p) => [to(p.easting, "mm"), to(p.northing, "mm"), to(p.elevation, "mm")].map((n) => {
    const bin = Math.round(n / MESH_RESOLUTION_MM);
    if (!Number.isSafeInteger(bin)) throw new Error("A terrain coordinate exceeds the exchange witness range.");
    return bin === 0 ? 0 : bin;
  }).join(","));
  const faces = surface.faces.map(({ a, b, c }) => [points[a], points[b], points[c]].sort().join("/")).sort();
  return JSON.stringify([[...points].sort(), faces]);
}

function surfaceFacts(surface: GradingSurface) {
  return { name: surface.name, role: surface.role, sourceLinearUnit: surface.sourceLinearUnit, normalizedLengthUnit: "mm",
    rawVertexUnit: surface.linearUnit, measurements: gradingSurfaceStats(surface) };
}

function nativeSurface(elements: Readonly<Record<string, unknown>>, id: string, role: "existing" | "proposed") {
  const record = Object.hasOwn(elements, id) ? elements[id] : undefined;
  if (!record || typeof record !== "object" || Reflect.get(record, "kind") !== GRADING_SURFACE_KIND || Reflect.get(record, "id") !== id) {
    throw new Error(`The saved model has no selected terrain record ${id}.`);
  }
  const pointCount = Reflect.get(record, "points")?.length;
  const faceCount = Reflect.get(record, "faces")?.length;
  const version = Reflect.get(record, "version");
  if (pointCount > MAX_TIN_POINTS || faceCount > MAX_TIN_FACES || !Number.isSafeInteger(version) || version < 0) {
    throw new Error(`The saved terrain record ${id} has no valid bounded revision witness.`);
  }
  const parsed = decodeGradingRecord(record);
  if (!parsed.ok) throw new Error(parsed.reason);
  if (parsed.surface.role !== role) throw new Error(`The saved terrain record ${id} does not have the selected ${role} role.`);
  return { surface: parsed.surface, version: version as number };
}

/**
 * Inspect retained bytes with native readers. No generator, model mutation, approval,
 * coordinate registration, or conversion is performed by this receipt.
 */
export function civilExchangeReceipt(artifacts: ExchangeArtifacts, selectionInput: ExchangeSelection) {
  const selection = exchangeSelectionSchema.parse(selectionInput);
  const roles = ["existing", "proposed"] as const;
  for (const field of ["sourceName", "nativeId", "returnedName", "ifcGlobalId"] as const) {
    if (selection.existing[field] === selection.proposed[field]) throw new Error(`Select distinct existing and proposed ${field} values.`);
  }
  const retainedArtifacts = Object.fromEntries(artifactNames.map((name) => [name, pin(artifacts[name], name)]));
  const observed = sourceRead(artifacts.sourceLandXml.bytes, "Original LandXML");
  const returned = sourceRead(artifacts.returnedLandXml.bytes, "Returned LandXML");
  const saved = modelHeader.parse(JSON.parse(decode(artifacts.nativeModel.bytes)));
  const cad = parseCadFile(artifacts.cad.bytes);
  if (cad.format !== selection.cadFormat) throw new Error("The retained CAD bytes do not match the selected CAD format.");
  const ifcText = decode(artifacts.ifc.bytes);
  const file = readStep(ifcText);
  if (!file.schemas.some((s) => s.startsWith("IFC"))) throw new Error("The retained IFC file does not declare an IFC schema.");
  const ifcSource = readIfcSource(ifcText, { sourceId: "civil-exchange", label: "Retained IFC", disciplines: ["civil"], collectObjectEvidence: true });
  const ifcPlan = planIfcImport(ifcSource, {
    model: { modelId: "civil-exchange-readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    referenceId: "civil-exchange-retained-ifc",
    sourceKey: "civil-exchange",
  });
  const selected = roles.map((role) => {
    const pick = selection[role];
    const original = namedSurface(observed.surfaces, pick.sourceName, "Original LandXML");
    const reexport = namedSurface(returned.surfaces, pick.returnedName, "Returned LandXML");
    const native = nativeSurface(saved.elements, pick.nativeId, role);
    const witness = mesh(native.surface);
    const allOccurrences = [...file.entities.values()].filter((e) => e.args[0]?.kind === "string" && e.args[0].value === pick.ifcGlobalId);
    const terrain = allOccurrences.length === 1 && allOccurrences[0]?.type === "IFCGEOGRAPHICELEMENT"
      && allOccurrences[0].args[8]?.kind === "enum" && allOccurrences[0].args[8].value === "TERRAIN" ? allOccurrences[0] : null;
    const result = ifcPlan.objectEvidence?.rows.find((e) => e.sourceId === pick.ifcGlobalId);
    const observedGeometry = terrain ? ifcSource.products.find((p) => p.sourceId === pick.ifcGlobalId)?.geometry : undefined;
    const plannedId = ifcPlan.converted.get(pick.ifcGlobalId);
    const plannedTerrain = plannedId ? ifcPlan.records.find((r) => r.id === plannedId && String(r.kind) === GRADING_SURFACE_KIND) : undefined;
    return { role, native: native.surface,
      evidence: {
        role,
        observedSource: surfaceFacts(original),
        nativeTerrain: { id: pick.nativeId, version: native.version, ...surfaceFacts(native.surface) },
        returnedOutput: surfaceFacts(reexport),
        sourceToNative: mesh(original) === witness ? "same_quantized_mesh" : "different_quantized_mesh",
        nativeToReturned: mesh(reexport) === witness ? "same_quantized_mesh" : "different_quantized_mesh",
        ifcObservation: { declaredPairingGlobalId: pick.ifcGlobalId, occurrenceCount: allOccurrences.length,
          terrainRecordObserved: terrain !== null, representationReferenceObserved: terrain?.args[6]?.kind === "ref",
          readerGeometryBoundsMm: observedGeometry?.bounds ?? null, readerGeometryLimitation: observedGeometry?.unread ?? null,
          readback: !terrain ? "terrain_not_observed" : plannedTerrain ? "native_terrain_candidate_only" : result?.outcome === "linked" ? "stays_linked" : "native_terrain_not_demonstrated",
          readerReason: result?.outcome === "linked" || result?.outcome === "unreadable" ? result.reason : null },
      },
    };
  });
  const [existing, proposed] = selected;
  if (!existing || !proposed) throw new Error("Expected both selected terrain roles.");
  const facePairs = existing.native.faces.length * proposed.native.faces.length;
  const quantity = facePairs <= MAX_OVERLAY_PAIRS ? cutFillBetween(existing.native, proposed.native) : null;
  return {
    schema: "civil.retained-exchange-receipt/v1",
    purpose: "readback_evidence_only",
    retainedArtifacts,
    model: { id: saved.modelId, revision: saved.revision },
    coordinates: { landXmlOrder: ["northing", "easting", "elevation"], nativeOrder: ["easting", "northing", "elevation"],
      meshResolutionMm: MESH_RESOLUTION_MM, datumRegistration: "not_verified" },
    landXml: { sourceNotes: observed.notes, returnedNotes: returned.notes },
    cad: { format: cad.format, version: cad.sourceVersion, readerUnit: cad.cadUnit ?? null,
      frame: "drawing_local_unregistered", boundsInReaderUnits: cad.vectors.segments.length + (cad.vectors.segments3d?.length ?? 0) ? cad.vectors.bounds : null,
      has3dVectors: Boolean(cad.vectors.segments3d?.length), entityCounts: cad.entityCounts,
      warnings: cad.warnings, nativeTerrainReadback: "not_supported_by_vector_underlay_reader" },
    ifc: { schemas: file.schemas, effectiveReaderScaleMm: lengthScale(file), danglingReferenceCount: danglingReferences(file).length,
      coordinateRegistration: "not_verified", candidateRecordsLanded: false },
    surfaces: selected.map((row) => row.evidence),
    nativeDerivedCutFill: quantity ? {
      state: "computed_from_native_overlap_only", unit: "m3", cut: to(quantity.cut, "m3"), fill: to(quantity.fill, "m3"), net: to(quantity.net, "m3"),
      areaUnit: "m2", overlapArea: to(quantity.overlapArea, "m2"), existingArea: to(quantity.existingArea, "m2"),
      proposedArea: to(quantity.proposedArea, "m2"), issues: quantity.issues,
    } : { state: "not_computed_face_pair_limit", facePairs },
  };
}
