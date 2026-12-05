// SPDX-License-Identifier: Apache-2.0
import {
  canonicalize, FITTING_FAMILY_POINT, PIPE_PRODUCT_POINT, SERVICE_POINT, pipeJointEndType,
  reviewRouteSelection, sha256HexOf, type ModelState, type RouteReviewInput, type RunSize,
} from "@permitzip/bim-kernel";
import { activePackSet, installedFirstPartyPacks, type ExtensionPoint, type PackSet } from "@permitzip/bim-kernel/packs";
import { measure, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { onWorkingWithTouched } from "./working";

type Native = ReturnType<typeof reviewRouteSelection>;
export interface RouteBasisInput extends RouteReviewInput {
  readonly model: { readonly id: string; readonly revision: number };
  /** Optional receipt from an earlier review of this exact selection and registry basis. */
  readonly expectedBasis?: string;
}

interface RegistryEvidence {
  readonly point: string;
  readonly rowId: string;
  readonly supplier: { readonly id: string; readonly version: string } | null;
  readonly digest: string;
}

type PipeSize = Extract<RunSize, { shape: "pipe" }>;
interface SizeBasis {
  readonly materialId: string;
  readonly storedSpec: string | null;
  readonly nominal: Measure;
}
type ProductFact =
  | (SizeBasis & { readonly state: "unavailable"; readonly reason: "product_missing" | "product_ambiguous" | "nominal_not_listed" | "nominal_ambiguous" | "incomplete_registry_row" })
  | (SizeBasis & { readonly state: "registered_dimensions"; readonly basis: "stored_spec" | "registered_material_default";
      readonly source: RegistryEvidence; readonly productName: string; readonly catalogueSpec: string; readonly standardLabel: string;
      readonly outside: Measure; readonly inside: Measure; readonly wall: Measure; readonly endTypes: readonly string[] });
type Member = { readonly id: string; readonly version: number } & (
  | { readonly state: "no_stock_product"; readonly use: "coordination_geometry" | "no_matching_registry" }
  | { readonly state: "dimension_basis"; readonly product: ProductFact }
  | { readonly state: "fitting_basis"; readonly familyId: string | null; readonly source: RegistryEvidence | null;
      readonly geometry: string | null; readonly joint: string | null; readonly portProducts: readonly { readonly port: string; readonly product: ProductFact }[] }
);
interface Unverified {
  readonly stockLengths: "not_supplied";
  readonly vendorPartNumbers: "not_supplied";
  readonly ratings: "not_supplied";
  readonly systemCapacity: "not_assessed";
  readonly fittingCompatibilityBeyondNativeGraph: "not_assessed";
  readonly installationAndFabrication: "not_assessed";
  readonly clearance: "not_assessed";
}
export type RouteBasisResult =
  | { readonly state: "not_checked"; readonly reason: string; readonly actualBasis?: string }
  | {
    readonly state: "basis_report";
    readonly model: RouteBasisInput["model"];
    readonly basisDigest: string;
    readonly source: RegistryEvidence | null;
    readonly graph: Native;
    readonly members: readonly Member[];
    readonly readiness: "not_established";
    readonly unverified: Unverified;
  };

const mm = (value: number) => measure("length", value, "mm");
const digest = (body: unknown) => `sha256:${sha256HexOf(canonicalize(body))}`;

function pin<T>(set: PackSet, point: ExtensionPoint<T>, row: T, rowId: string, facts: unknown): RegistryEvidence {
  // Identify the pack that supplied the row in force, not the namespace written on a model element.
  const known = new Set([...set.packs, ...installedFirstPartyPacks()].map((pack) => pack.manifest.id));
  const owners = [...known].flatMap((id) => {
    const pack = set.pack(id);
    return pack?.contributions.some((c) => c.pointId === point.id && c.items.includes(row)) ? [pack.manifest] : [];
  });
  const supplier = owners.length === 1 ? { id: owners[0]!.id, version: owners[0]!.version } : null;
  return { point: point.id, rowId, supplier, digest: digest({ point: point.id, rowId, supplier, facts }) };
}

function sizeFact(set: PackSet, size: PipeSize): ProductFact {
  const basis = { materialId: size.materialId ?? size.material, storedSpec: size.spec ?? null, nominal: mm(size.nominalMm) };
  const unavailable = (reason: Extract<ProductFact, { state: "unavailable" }>["reason"]): ProductFact => ({ ...basis, state: "unavailable", reason });
  const matches = set.items(PIPE_PRODUCT_POINT).filter((row) => row.materialId === basis.materialId &&
    (size.spec === undefined ? row.defaultForMaterial === true : row.spec === size.spec));
  if (!matches.length) return unavailable("product_missing");
  if (matches.length > 1) return unavailable("product_ambiguous");
  const parent = matches[0]!;
  // This is a receipt for the exact dimension row, not the geometry engine's nearest-size fallback.
  const rows = parent.sizes.filter((row) => Math.abs(row.nominalIn * 25.4 - size.nominalMm) <= 1e-6);
  if (!rows.length) return unavailable("nominal_not_listed");
  if (rows.length > 1) return unavailable("nominal_ambiguous");
  const row = rows[0]!;
  if (!parent.standard.trim() || !parent.endTypes.length || ![row.odMm, row.idMm, row.wallMm].every(Number.isFinite) ||
      row.idMm <= 0 || row.odMm <= row.idMm || row.wallMm <= 0) return unavailable("incomplete_registry_row");
  const facts = { nominal: basis.nominal, materialId: parent.materialId, productName: parent.name, catalogueSpec: parent.spec,
    standardLabel: parent.standard, outside: mm(row.odMm), inside: mm(row.idMm), wall: mm(row.wallMm), endTypes: [...parent.endTypes] };
  return { ...basis, ...facts, state: "registered_dimensions", basis: size.spec === undefined ? "registered_material_default" : "stored_spec",
    source: pin(set, PIPE_PRODUCT_POINT, parent, parent.id, facts) };
}

function memberFacts(set: PackSet, model: ModelState, graph: Native): Member[] {
  const families = set.items(FITTING_FAMILY_POINT);
  const facts: Member[] = [];
  const cache = new Map<string, ProductFact>();
  const dimensions = (size: PipeSize) => {
    const key = JSON.stringify([size.material, size.materialId ?? null, size.spec ?? null, size.nominalMm]);
    let found = cache.get(key);
    if (!found) { found = sizeFact(set, size); cache.set(key, found); }
    return found;
  };
  for (const id of graph.members.map((row) => row.id)) {
    const el = model.elements[id]!;
    const base = { id, version: el.version };
    if (el.kind === "run_segment") {
      facts.push(el.size.shape === "pipe" ? { ...base, state: "dimension_basis", product: dimensions(el.size) } :
        { ...base, state: "no_stock_product", use: el.domain === "profile" ? "coordination_geometry" : "no_matching_registry" });
    } else if (el.kind === "run_fitting") {
      const familyId = el.family ?? null;
      const family = families.find((entry) => entry.family.id === familyId);
      const detail = family ? { name: family.family.name, domain: family.family.domain, angle: family.family.angles,
        geometry: family.family.geometry, method: family.family.loss } : null;
      facts.push({ ...base, state: "fitting_basis", familyId, source: family && detail ? pin(set, FITTING_FAMILY_POINT, family, family.family.id, detail) : null,
        geometry: detail?.geometry ?? null, joint: el.domain === "pipe" ? pipeJointEndType(el.params) ?? null : null,
        portProducts: el.ports.flatMap((port) => port.size.shape === "pipe" ? [{ port: port.id, product: dimensions(port.size) }] : []) });
    }
  }
  return facts;
}

export function reviewRouteBasis(ctx: ScriptContext, input: RouteBasisInput): RouteBasisResult {
  return onWorkingWithTouched(ctx, "routes.reviewBasis", (model, touched) => {
    const unchecked = (reason: string): RouteBasisResult => ({ state: "not_checked", reason });
    if (touched.length) return unchecked("Review the saved route before staging model edits.");
    if (input?.model?.id !== model.modelId || input.model.revision !== model.revision) return unchecked("The selected model or saved revision did not match.");
    if (!Array.isArray(input.members) || !input.members.length || input.members.length > 128) return unchecked("Select one to 128 native route members.");
    if (input.expectedBasis !== undefined && !/^sha256:[a-f0-9]{64}$/.test(input.expectedBasis)) return unchecked("Give an exact earlier route-basis digest.");
    // The kernel reports unfulfilled declarations by reference. Keep script-realm objects
    // out of the fingerprinted JSON; only copy the expected port identities into the host realm.
    const graph = reviewRouteSelection(model, {
      system: input.system, members: [...input.members],
      expectedOpen: input.expectedOpen?.map(({ elementId, port }) => ({ elementId, port })),
    }, (id) => { ctx.model.get(id); });
    const set = activePackSet();
    const service = set.items(SERVICE_POINT).find((row) => row.id === graph.system.kind);
    const source = service ? pin(set, SERVICE_POINT, service, service.id, { id: service.id, label: service.label,
      routeProfile: service.routeProfile ?? null, medium: service.medium, regime: service.regime, discipline: service.discipline }) : null;
    const members = memberFacts(set, model, graph);
    const modelPin = { id: model.modelId, revision: model.revision };
    const basisDigest = digest({ model: modelPin, graph, source, members });
    if (input.expectedBasis !== undefined && input.expectedBasis !== basisDigest) {
      return { state: "not_checked", reason: "The route, selection or registry facts changed. Review the current basis again.", actualBasis: basisDigest };
    }
    return { state: "basis_report", model: modelPin, basisDigest, graph, source, members, readiness: "not_established",
      unverified: { stockLengths: "not_supplied", vendorPartNumbers: "not_supplied", ratings: "not_supplied", systemCapacity: "not_assessed",
        fittingCompatibilityBeyondNativeGraph: "not_assessed", installationAndFabrication: "not_assessed", clearance: "not_assessed" } };
  });
}
