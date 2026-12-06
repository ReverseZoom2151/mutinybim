/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, builtinPartType, canonicalBytes, DEFAULT_SETTINGS, executeCommand, partConnector, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (s: string) => new TextEncoder().encode(s);
const json = (value: unknown) => encode(JSON.stringify(value));
const hash = (bytes: Uint8Array, alg = "sha512") => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;

function send(model: ModelState, cmd: Command) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function fixture() {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "synthetic-service-boundary", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const levelId = "service-level";
  model = send(model, { type: "create_level", levelId, name: "Service", elevationMm: 1000 });
  for (const [partId, typeId, x] of [["transformer", "builtin:transformer-75kva@1", 2000], ["panel", "builtin:panelboard-225@1", 5000]] as const) {
    const type = builtinPartType(typeId);
    if (!type) throw new Error("Missing synthetic equipment type");
    model = send(model, { type: "place_part", partId, typeId, partType: type.definition, levelId, position: { x, y: 0 }, offsetMm: 0, mark: partId });
  }
  model = send(model, { type: "create_service_link", linkId: "feeder-a", sourceId: "transformer", members: [{ elementId: "panel" }] });
  const location = (partId: string, connectorId: string) => {
    const part = model.elements[partId];
    if (part?.kind !== "part") throw new Error("Part not placed");
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error("Part type not saved");
    const world = partConnector(part, type, connectorId);
    if (!world) throw new Error("Connector not read");
    return { partId, connectorId, levelId, pointMm: { ...world.position, z: world.position.z + 1000 } };
  };
  const boundary = { schema: "utility-boundary-evidence/v1", boundaryId: "B-1", revision: "R-1", locationBasis: "survey_reference", toleranceMm: 2,
    utility: location("transformer", "primary"), customer: location("panel", "feeder"), feederId: "feeder-a", feederSourcePort: "secondary" };
  const boundaryDigest = hash(json(boundary), "sha384");
  const design = { id: "design-r1", boundaryDigest, capacity: { value: 75, unit: "kVA" }, voltage: { value: 208, unit: "V" }, frequency: { value: 60, unit: "Hz" } };
  const refs = [{ id: "route-plan", digest: hash(encode("Synthetic route reference"), "sha256") }];
  const records = { schema: "utility-connection-records/v1", references: refs, design,
    estimate: { id: "estimate-a", boundaryDigest, issuer: "Estimator", currency: "EUR", minor: 124000 },
    issuedCharge: { id: "charge-a", boundaryDigest, issuer: "SyntheticUtility", currency: "EUR", minor: 200000 },
    authority: { id: "record-r1", issuer: "SyntheticUtility", status: "accepted_in_record", boundaryDigest, designId: design.id,
      designDigest: hash(canonicalBytes(design)), dependencies: refs } };
  return { model, boundary, records };
}

async function open(model: ModelState, boundary: unknown, records: unknown, options: { receipt?: string; sourcePin?: string } = {}) {
  const position = json(boundary), sources = json(records);
  const scope = json({ schema: "utility-boundary-selection/v1", modelId: model.modelId, boundaryDigest: hash(position, "sha384"),
    recordsDigest: options.sourcePin ?? hash(sources, "sha256"), requiredReferences: ["route-plan"] });
  const disk = new Map([["saved.json", encode(modelFileText(model))], ["scope.json", scope], ["boundary.json", position], ["records.json", sources]]);
  let out = "", err = "";
  const reads: string[] = [];
  const code = await runMutiny(["utility-boundary-replay", "saved.json", "--selection", "scope.json", "--boundary", "boundary.json", "--records", "records.json",
    ...(options.receipt ? ["--receipt", options.receipt] : []), "--json"], {
    repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
    readFileIfExists: async (name) => { reads.push(name); return disk.get(name) ?? null; },
    writeFile: async () => { throw new Error("This local evidence command never writes files"); },
    stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
  });
  return { code, report: out ? JSON.parse(out) : null, err, reads };
}

it("keeps native electrical endpoints, documentary status and exact charge evidence separate", async () => {
  const { model, boundary, records } = fixture();
  const result = await open(model, boundary, records);
  expect(result).toMatchObject({ code: 0, report: { purpose: "documentary_reference_only_no_approval", unresolved: false, standing: "not_replayed",
    boundary: { nativeMatches: true, locationBasis: "survey_reference", utility: { voltageV: 480 }, customer: { voltageV: 208 }, feeder: { matchesNativeEnds: true } },
    design: { capacityVa: 75000, voltageV: 208, frequencyHz: 60 }, estimate: { amount: { minor: 124000, currency: "EUR" } },
    utilityIssuedCharge: { amount: { minor: 200000, currency: "EUR" } }, authorityEvidence: { citedStatus: "accepted_in_record", standing: "record_scope_matches", issuerIdentity: "not_authenticated" } } });
  expect(result.reads).toEqual(["saved.json", "scope.json", "boundary.json", "records.json"]);
  const receipt = result.report.basisDigest;
  expect(receipt).toMatch(/^sha512:[0-9a-f]{128}$/);
  expect(await open(model, boundary, records, { receipt })).toMatchObject({ code: 0, report: { standing: "matches_review" } });
  const moved = send(model, { type: "move_elements", ids: ["panel"], delta: { x: 50, y: 0 } });
  expect(await open(moved, boundary, records, { receipt })).toMatchObject({ code: 1, report: { standing: "review_stale",
    boundary: { nativeMatches: false, customer: { state: "position_or_level_changed" }, feeder: { matchesNativeEnds: true } },
    authorityEvidence: { standing: "record_scope_unverified" } } });
});

it("a changed design, missing dependency or mismatched boundary cannot carry forward cited authority scope", async () => {
  const { model, boundary, records } = fixture();
  const smaller = { ...records, design: { ...records.design, capacity: { value: 50, unit: "kVA" } } };
  expect(await open(model, boundary, smaller)).toMatchObject({ code: 1, report: { design: { capacityVa: 50000 },
    estimate: { amount: { minor: records.estimate.minor, currency: records.estimate.currency } },
    utilityIssuedCharge: { amount: { minor: records.issuedCharge.minor, currency: records.issuedCharge.currency } }, authorityEvidence: { standing: "record_scope_unverified" } } });
  expect(await open(model, boundary, { ...records, references: [] })).toMatchObject({ code: 1, report: { references: [{ documentaryPin: null }],
    authorityEvidence: { standing: "record_scope_unverified" } } });
  expect(await open(model, boundary, { ...records, authority: { ...records.authority, status: "submitted" } })).toMatchObject({ code: 1,
    report: { authorityEvidence: { citedStatus: "submitted", standing: "record_scope_matches" } } });
  expect(await open(model, { ...boundary, feederSourcePort: "primary" }, records)).toMatchObject({ code: 1, report: { boundary: {
    utility: { state: "matches_documented_position" }, customer: { state: "matches_documented_position" }, feeder: { matchesNativeEnds: false }, nativeMatches: false,
  } } });
  expect(await open(model, { ...boundary, locationBasis: "proposed", revision: "R-2" }, records)).toMatchObject({ code: 1,
    report: { boundary: { nativeMatches: true }, utilityIssuedCharge: { amount: null }, authorityEvidence: { standing: "record_scope_unverified" } } });
  expect(await open(model, boundary, { ...records, design: { ...records.design, capacity: { value: 75, unit: "kW" } } })).toMatchObject({ code: 1,
    report: { design: { capacityVa: null }, authorityEvidence: { standing: "record_scope_unverified" } } });
  expect(await open(model, boundary, smaller, { sourcePin: hash(json(records), "sha256") })).toMatchObject({ code: 1,
    err: "The connection records file differs from the independently retained digest.", report: null });
});
