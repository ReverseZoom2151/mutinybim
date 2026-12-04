import assert from "node:assert/strict";
import test from "node:test";
import { exportIfc, readStep } from "@permitzip/bim-ifc";
import { accountImport } from "./exchange-accounting.mts";
import { cappedFixture, foreignFixture, only, placedModel, PROJECT, replaceRow, STAMP, stepShuffle } from "./exchange-fixtures.mts";
import { placementEvidence } from "./exchange-placement.mts";
import { accountProposal, noOp } from "./exchange-run.mts";
import { compareSemantics, guid, inspected, ref } from "./exchange-semantics.mts";
import { exportFixture } from "./fixture.mts";

const bytes = (text: string) => Buffer.from(text);
const a = exportFixture();

function near(actual: readonly number[] | null | undefined, expected: readonly number[], eps = 1e-8) {
  assert(actual);
  assert.equal(actual.length, expected.length);
  assert(actual.every((val, i) => Math.abs(val - expected[i]!) <= eps), JSON.stringify({ actual, expected, eps }));
}

test("semantic facts survive STEP renumbering and DATA record reorder", () => {
  const shuffled = stepShuffle(a.text);
  assert.notDeepEqual([...readStep(a.text).entities.keys()], [...readStep(shuffled).entities.keys()]);
  const report = compareSemantics(bytes(a.text), bytes(shuffled));
  assert.equal(report.sourceProducts, 2);
  assert(report.sourceFacts > report.sourceProducts);
  assert.notEqual(report.sourceSha256, report.resultSha256);
  assert.equal(report.inScopeEqual, true);
});

test("semantic comparison detects a changed authored property despite identical occurrence IDs", () => {
  const changed = exportFixture("true");
  const report = compareSemantics(bytes(a.text), bytes(changed.text));
  assert.equal(report.inScopeEqual, false);
  assert.deepEqual(report.differences, [{
    fact: ["property", a.report.globalIds.wall, "Pset_WallCommon", "IsExternal"],
    before: [["typed", "IFCBOOLEAN", ["enum", "F"]], null],
    after: [["typed", "IFCBOOLEAN", ["enum", "T"]], null],
  }]);
});

test("semantic comparison detects a removed fill relationship without deleting its endpoint products", () => {
  const fill = only(a.text, "IFCRELFILLSELEMENT");
  const changed = replaceRow(a.text, fill, () => "");
  const report = compareSemantics(bytes(a.text), bytes(changed));
  assert.equal(report.resultProducts, 2);
  assert.equal(report.inScopeEqual, false);
  assert(report.differences.some((row) => row.fact[0] === "hosted-filler" &&
    row.fact[1] === a.report.globalIds.wall && row.fact[2] === a.report.globalIds.door && row.after === null));
});

test("a semantic result cannot pass a corrupt file or an empty source scope", () => {
  const fill = only(a.text, "IFCRELFILLSELEMENT");
  const bad = replaceRow(a.text, fill, (line) => line.replace(/#\d+\);$/, "#99999999);"));
  assert.throws(() => compareSemantics(bytes(a.text), bytes(bad)), /invalid or duplicate GlobalIds or dangling references/);
  const c = foreignFixture();
  const wall = only(c, "IFCWALL");
  const narrowed = replaceRow(c, wall, (line) => line.replace("IFCWALL", "IFCCOLUMN"));
  assert.throws(() => compareSemantics(bytes(narrowed), bytes(narrowed)), /No in-scope source products/);
});

test("independent own-IFC placement witnesses measure units, world placement, true north and georeference", () => {
  const georef = exportIfc({ model: placedModel(), project: PROJECT, timeStamp: STAMP });
  const result = placementEvidence(inspected(bytes(georef.text)).file);
  assert.equal(result.metres, 0.001);
  near(result.north, [1, 0]);
  assert(result.map);
  near(result.map.offsetM, [123, 456, 7]);
  near(result.map.x, [0, 1, 0]);
  assert.equal(result.map.scale, 0.001);
  const door = result.measured.find((row) => row.globalId === georef.report.globalIds.door);
  assert(door?.measured);
  near(door.originM, [1.5, 0, 0]);
  near(door.sharedOriginM, [123, 457.5, 7]);
  near(door.x, [1, 0, 0]);

  const step = inspected(bytes(georef.text)).file;
  const context = only(georef.text, "IFCGEOMETRICREPRESENTATIONCONTEXT");
  const north = ref(step, context.args[5], "IFCDIRECTION");
  const wrongNorth = replaceRow(georef.text, north, () => "#" + north.id + "=IFCDIRECTION((0.,-1.));");
  const wrong = placementEvidence(inspected(bytes(wrongNorth)).file);
  assert.throws(() => near(wrong.north, [1, 0]), /actual/);

  const conversion = only(georef.text, "IFCMAPCONVERSION");
  const wrongScale = replaceRow(georef.text, conversion, (line) => line.replace(/,[^,]+\);$/, ",0.01);"));
  const shifted = placementEvidence(inspected(bytes(wrongScale)).file).measured.find((row) => row.globalId === georef.report.globalIds.door);
  assert(shifted?.measured);
  assert.throws(() => near(shifted.sharedOriginM, [123, 457.5, 7]), /actual/);
});

test("capped real receipt accounts for all 183 source occurrences without confusing omission with unreadability", async () => {
  const result = await accountProposal(cappedFixture(61));
  assert.equal(result.account.complete, true, result.account.issues.join(", "));
  assert.deepEqual(result.account.counts, { converted: 61, linked: 61, unreadable: 61, refused: 0, unaccounted: 0 });
  assert.deepEqual(result.account.receipt, { total: 183, listed: 180, omitted: 3 });
  assert.deepEqual(result.account.rows.filter((row) => row.receiptStatus === "not-listed").map((row) => row.outcome).sort(),
    ["converted", "linked", "unreadable"]);

  const curtailed = accountImport({ ...result.input, receipt: { ...result.input.receipt, rows: [] } });
  assert.equal(curtailed.complete, false);
});

test("real branch refusal stays linked in the receipt but is not mistaken for a planner rejection or conversion", async () => {
  const result = await accountProposal(cappedFixture(2), true);
  assert.equal(result.account.complete, true);
  assert.deepEqual(result.account.counts, { converted: 1, linked: 2, unreadable: 2, refused: 1, unaccounted: 0 });
  const refused = result.account.rows.find((row) => row.outcome === "refused");
  assert(refused);
  assert.equal(result.input.receipt.rows.find((row) => row.sourceId === refused.sourceId)?.outcome, "linked");
  assert.equal(accountImport({ ...result.input, refused: [] }).complete, false);

  const rows = result.input.receipt.rows.filter((row) => row.sourceId !== refused.sourceId);
  assert.equal(accountImport({ ...result.input, receipt: { ...result.input.receipt, rows } }).complete, false);
});

test("a candidate lost by the reader cannot become unreadable just because a receipt row is missing", async () => {
  const result = await accountProposal(cappedFixture(2));
  const { receipt, ...input } = result.input;
  const products = input.source.products.filter((row) => row.name !== "Orphan 1");
  const missing = input.source.products.find((row) => row.name === "Orphan 1");
  const counterexample = accountImport({ ...input, source: { ...input.source, products } });
  assert.equal(counterexample.complete, false);
  assert.equal(counterexample.rows.find((row) => row.sourceId === missing?.sourceId)?.outcome, "unaccounted");
  assert.equal(counterexample.receipt, null);
  const forged = { ...receipt, rows: receipt.rows.map((row) => row.outcome === "linked" ? { ...row, outcome: "unreadable" as const } : row) };
  assert.equal(accountImport({ ...result.input, receipt: forged }).complete, false);
});

test("native no-op round trip preserves measured product facts, the hosted filler and measured positions", () => {
  const result = noOp(a.text);
  assert.equal(result.account.complete, true);
  assert.equal(result.account.counts.converted, 2);
  assert.deepEqual(result.missingReexports, []);
  assert.equal(result.semantics.inScopeEqual, true);
  assert.deepEqual(result.sourcePlacement.measured, result.resultPlacement.measured);
});

test("independently authored metre IFC reimports at the right axes and position but reports lost source facts", () => {
  const input = foreignFixture();
  const wallGuid = guid(only(input, "IFCWALL"));
  const result = noOp(input);
  assert.equal(result.account.complete, true);
  assert.equal(result.account.counts.converted, 1);
  assert.deepEqual(result.missingReexports, []);
  assert.equal(result.sourcePlacement.metres, 1);
  assert.equal(result.resultPlacement.metres, 0.001);
  assert.equal(result.semantics.inScopeEqual, false);
  assert(result.semantics.differences.some((row) => row.fact.join("/") === "property/" + wallGuid + "/SyntheticForeignFacts/FabricationNote" && row.after === null));
  for (const scope of [result.sourcePlacement, result.resultPlacement]) {
    const [row] = scope.measured;
    assert.equal(row?.globalId, wallGuid);
    assert(row?.measured);
    near(row.originM, [0.25, 1.5, 4]);
    near(row.x, [0, 1, 0]);
    near(row.z, [0, 0, 1]);
  }
});
