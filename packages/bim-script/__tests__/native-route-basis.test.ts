/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { runInNewContext } from "node:vm";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/data-hall-route-review";
import { checkScriptOutput, defineScript, resolveValues, routes, runScript, sliceModel, type RouteBasisInput, type RouteBasisResult, type ScriptDefinition } from "../src";

const name = "route-basis";
const empty: ModelState = { modelId: name, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (model: ModelState, script: ScriptDefinition, values: Parameters<typeof resolveValues>[1] = {}) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: resolveValues(script.manifest, values), scriptHash: "route-basis" });
let model: ModelState;
beforeAll(async () => {
  const output = await execute(empty, example);
  const checked = checkScriptOutput(empty, output, { features: SERVER_FEATURES, pictures: false, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw Error(JSON.stringify(checked));
});

function scope(specimen = model, route = "supply"): RouteBasisInput {
  const p = `hall-${route}`;
  return { model: { id: specimen.modelId, revision: specimen.revision }, system: `${p}-system`,
    members: [`${p}-s1`, `${p}-f1`, `${p}-s2`],
    expectedOpen: [{ elementId: `${p}-s1`, port: "start" }, { elementId: `${p}-s2`, port: "end" }] };
}
async function review(specimen = model, input = scope(specimen)) {
  const original = JSON.stringify(specimen);
  const script = defineScript({
    kind: "layout", reads: example.manifest.reads, parameters: {},
    run(ctx) { ctx.report("Review", routes.reviewBasis(ctx, input)); },
  });
  const output = await execute(specimen, script);
  expect(output).toMatchObject({ kind: "edits", batches: [], steps: 0 });
  expect(JSON.stringify(specimen)).toBe(original);
  return output.report?.[0]?.value as RouteBasisResult;
}

it("pins the listed native size row and actual selected fitting, without treating either as stock or a rating", async () => {
  const result = await review();
  expect(result).toMatchObject({
    state: "basis_report", readiness: "not_established", model: { id: name, revision: model.revision },
    graph: { standing: "continuous_selection", intentionalOpen: scope().expectedOpen },
    source: { rowId: "chilled_water_supply", supplier: { id: "mechanical" } },
    unverified: { stockLengths: "not_supplied", vendorPartNumbers: "not_supplied", ratings: "not_supplied", installationAndFabrication: "not_assessed" },
  });
  if (result.state !== "basis_report") throw Error(result.reason);
  const segment = result.members.find((member) => member.id === "hall-supply-s1");
  const fitting = result.members.find((member) => member.id === "hall-supply-f1");
  expect(segment).toMatchObject({ state: "dimension_basis", product: { state: "registered_dimensions",
    basis: "registered_material_default", storedSpec: null, catalogueSpec: "sch40", materialId: "steel",
    standardLabel: "ASTM A53 / ASME B36.10M", nominal: { value: 0.0508 },
    outside: { value: expect.closeTo(0.060325, 10) }, wall: { value: expect.closeTo(0.003912, 10) },
    source: { point: "kernel.pipe_product", supplier: { id: "plumbing_gas" }, digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) } } });
  expect(fitting).toMatchObject({ state: "fitting_basis", familyId: expect.any(String),
    source: { point: "kernel.fitting_family", digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) } });
  if (fitting?.state !== "fitting_basis") throw Error("The native fitting is missing.");
  expect(fitting.portProducts).toHaveLength(2);
  expect(fitting.portProducts.every(({ product }) => product.state === "registered_dimensions")).toBe(true);
  const viaNamedExample = await execute(model, example, { review_basis_only: true, model_id: name, revision: model.revision,
    route_prefix: "hall-supply", system_id: "hall-supply-system" });
  expect(viaNamedExample).toMatchObject({ batches: [], steps: 0, report: [{ value: { basisDigest: result.basisDigest } }] });
});

it.each(["tray", "busway"])("keeps the native %s graph and fitting identity but does not infer a rated stock product", async (route) => {
  const result = await review(model, scope(model, route));
  expect(result).toMatchObject({ state: "basis_report", readiness: "not_established", graph: { standing: "continuous_selection" },
    source: { supplier: { id: "electrical" } }, unverified: { stockLengths: "not_supplied", ratings: "not_supplied" },
    members: [
      { state: "fitting_basis", source: { supplier: { id: "electrical" } }, geometry: "mitred_elbow", portProducts: [] },
      { state: "no_stock_product", use: "coordination_geometry" },
      { state: "no_stock_product", use: "coordination_geometry" },
    ],
  });
});

it("does not use a built-in fallback when the selected record names a missing product, or accept a rounded nominal as exact", async () => {
  const route = model.elements["hall-supply-s1"];
  if (route?.kind !== "run_segment" || route.size.shape !== "pipe") throw Error("Missing synthetic pipe.");
  const change = (size: typeof route.size) => ({
    ...model, elements: { ...model.elements, [route.id]: { ...route, size } },
  });
  const explicit = await review(change({ ...route.size, spec: "sch40" }));
  expect(explicit).toMatchObject({ state: "basis_report", members: expect.arrayContaining([
    expect.objectContaining({ id: route.id, product: expect.objectContaining({ state: "registered_dimensions", basis: "stored_spec", storedSpec: "sch40" }) }),
  ]) });
  for (const [size, reason] of [
    [{ ...route.size, materialId: "sample.unavailable" }, "product_missing"],
    [{ ...route.size, spec: "sample-missing" }, "product_missing"],
    [{ ...route.size, nominalMm: 51.2 }, "nominal_not_listed"],
  ] as const) {
    const specimen = change(size);
    const result = await review(specimen);
    expect(result).toMatchObject({ state: "basis_report", readiness: "not_established", members: expect.arrayContaining([
      expect.objectContaining({ id: route.id, product: expect.objectContaining({ state: "unavailable", reason }) }),
    ]) });
  }
});

it("keeps incomplete graphs separate and refuses a stale revision or a changed registry digest", async () => {
  const input = scope();
  const foreign = runInNewContext(`(${JSON.stringify({ ...input, members: input.members.slice(1) })})`) as RouteBasisInput;
  expect(await review(model, foreign)).toMatchObject({
    state: "basis_report", graph: { standing: "incomplete", expectedOpenNotFound: [{ elementId: "hall-supply-s1", port: "start" }] }, readiness: "not_established",
  });
  expect(await review(model, { ...input, model: { id: name, revision: model.revision + 1 } })).toMatchObject({ state: "not_checked", reason: expect.stringMatching(/revision/) });
  const original = await review();
  if (original.state !== "basis_report") throw Error(original.reason);
  expect(await review(model, { ...input, expectedBasis: original.basisDigest })).toEqual(original);
  expect(await review(model, { ...input, expectedBasis: `sha256:${"f".repeat(64)}` })).toMatchObject({
    state: "not_checked", reason: expect.stringMatching(/registry facts changed/), actualBasis: original.basisDigest,
  });
});
