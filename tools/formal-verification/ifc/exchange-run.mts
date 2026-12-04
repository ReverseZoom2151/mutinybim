import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exportIfc, readIfcSource } from "@permitzip/bim-ifc";
import { canonicalJson, landImport, planIfcImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { landImportOnBranch, type ImportLandDeps } from "../../../services/bim-authority/src/import/land";
import { accountImport } from "./exchange-accounting.mts";
import { ACTOR, blankModel, cappedFixture, foreignFixture, only, placedModel, PROJECT, replaceRow, STAMP, stepShuffle } from "./exchange-fixtures.mts";
import { placementEvidence } from "./exchange-placement.mts";
import { compareSemantics, inspected } from "./exchange-semantics.mts";
import { exportFixture } from "./fixture.mts";

const READ = { sourceId: "formal-exchange", label: "Synthetic IFC", disciplines: ["architecture"], collectObjectEvidence: true };
const PLAN = { referenceId: "formal-exchange-reference", sourceKey: "formal-exchange-version" };
const asBytes = (text: string) => Buffer.from(text, "utf8");

export function noOp(ifc: string) {
  const file = inspected(asBytes(ifc)).file;
  const base = blankModel();
  const source = readIfcSource(ifc, READ);
  const plan = planIfcImport(source, { ...PLAN, model: base });
  const result = withUpgradePolicy(() => true, () => landImport(base, plan.records));
  const output = exportIfc({ model: result.model, project: PROJECT, timeStamp: STAMP });
  const outputFile = inspected(asBytes(output.text)).file;
  const account = accountImport({ file, source, plan, landed: result.model, refused: [...result.dropped, ...result.dependents] });
  const semantics = compareSemantics(asBytes(ifc), asBytes(output.text));
  const take = new Set(account.rows.filter((row) => row.outcome === "converted").map((row) => row.sourceId));
  const sourcePlacement = placementEvidence(file, take);
  const resultPlacement = placementEvidence(outputFile, take);
  const kept = new Set(resultPlacement.measured.map((row) => row.globalId));
  return { output: output.text, account, semantics, sourcePlacement, resultPlacement,
    missingReexports: [...take].filter((id) => !kept.has(id)), exportWarnings: output.report.warnings, revisions: result.revisions };
}

export async function accountProposal(ifc: string, refuseFirstWall = false) {
  const file = inspected(asBytes(ifc)).file;
  const initial = blankModel();
  const source = readIfcSource(ifc, READ);
  const host = await InMemoryBranchHost.start(initial);
  const main = await host.main.store.head();
  const plan = planIfcImport(source, { ...PLAN, model: main });
  const wall = source.products.find((product) => product.entity === "IfcWall");
  const existingId = refuseFirstWall && wall ? plan.converted.get(wall.sourceId) : undefined;
  if (refuseFirstWall) assert(existingId, "No converted wall for the branch collision control");
  const refused: { id: NonNullable<typeof existingId>; reason: string }[] = [];
  const deps: ImportLandDeps = {
    createBranch: (input) => host.registry.create({ baseModelId: main.modelId, ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const branch = await host.open(id);
      assert(branch);
      if (existingId) {
        // A synthetic race: create an unrelated record with the planned id
        // after planning and before landing. The real sequencer must refuse
        // only that candidate, and not miscount the collision as converted.
        const level = await branch.sequencer.submit({
          idempotencyKey: "formal-branch-level", baseRevision: (await branch.store.head()).revision,
          actor: ACTOR, command: { type: "create_level", levelId: existingId, name: "Synthetic collision", elevationMm: 9999 },
        });
        assert.equal(level.status, "committed");
      }
      return { head: () => branch.sequencer.head(), upgradePolicy: () => branch.sequencer.upgradePolicy(),
        submit: async (...args) => {
          const outcome = await branch.sequencer.submit(...args);
          if (outcome.status === "rejected" && existingId && outcome.error.elementIds.includes(existingId)) {
            refused.push({ id: existingId, reason: outcome.error.message });
          }
          return outcome;
        } };
    },
  };
  const landing = await landImportOnBranch(deps, { ...PLAN, main, source, branchName: "Synthetic IFC proposal", actor: ACTOR });
  assert.equal(landing.status, "done");
  if (landing.status !== "done") throw new Error("Proposal did not land");
  if (refuseFirstWall) assert.equal(refused.length, 1, "The real sequencer must report the refused record");
  const branch = await host.open(landing.branch.modelId);
  assert(branch);
  assert.equal(canonicalJson(await host.main.store.head()), canonicalJson(main), "Import proposal changed Main");
  const landed: ModelState = await branch.store.head();
  const receipt = landing.report.objectEvidence;
  assert(receipt, "Expected a finished proposal receipt");
  return { input: { file, source, plan, landed, refused, receipt }, report: landing.report,
    account: accountImport({ file, source, plan, landed, refused, receipt }) };
}

async function generate(directory: string, inputs: readonly string[]) {
  mkdirSync(directory);
  const artifacts: { name: string; sha256: string }[] = [];
  const report: Record<string, unknown> = {
    format: "mutiny-formal-ifc-exchange/1",
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8" }).trim(),
    tool: { name: "MutinyBIM IFC with independent scoped STEP projection", node: process.version },
    limits: ["IFC4X3_ADD2, SI metre or millimetre placement, wall/door/window/slab occurrences, direct single-value properties and selected relationships.",
      "Scope-specific accounting and disclosure of measured change, not lossless arbitrary IFC or schema validation."],
  };
  function save(name: string, body: unknown) {
    const bytes = typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n";
    writeFileSync(join(directory, name), bytes, { flag: "wx" });
    artifacts.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const native = exportFixture().text;
  const scopeInputs: [string, string][] = [["native-export", native], ["foreign-metre", foreignFixture()]];
  if (inputs.length > 10) throw new Error("At most ten optional IFC files per run");
  for (const [i, input] of inputs.entries()) {
    if (statSync(input).size > 32 * 1024 * 1024) throw new Error("Optional IFC file exceeds 32 MiB");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(input));
    scopeInputs.push(["external-" + (i + 1), text]);
  }
  for (const [label, input] of scopeInputs) {
    const { output, ...result } = noOp(input);
    if (!label.startsWith("external-")) {
      assert(result.account.complete, result.account.issues.join(", "));
      assert.equal(result.missingReexports.length, 0);
    }
    save(label + ".source.ifc", input);
    save(label + ".reexport.ifc", output);
    report[label] = result;
  }
  const geo = exportIfc({ model: placedModel(), project: PROJECT, timeStamp: STAMP }).text;
  save("georeference.source.ifc", geo);
  report.georeference = placementEvidence(inspected(asBytes(geo)).file);
  const fills = only(native, "IFCRELFILLSELEMENT");
  const comparisons: Record<string, unknown> = {};
  for (const [label, variant, expectEqual] of [
    ["renumbered-and-reordered", stepShuffle(native), true],
    ["changed-boolean", exportFixture("true").text, false],
    ["missing-fill", replaceRow(native, fills, () => ""), false],
  ] as const) {
    const comparison = compareSemantics(asBytes(native), asBytes(variant));
    assert.equal(comparison.inScopeEqual, expectEqual);
    save(label + ".ifc", variant);
    comparisons[label] = comparison;
  }
  report.comparisons = comparisons;
  const capIfc = cappedFixture(61);
  const cap = await accountProposal(capIfc);
  assert(cap.account.complete, cap.account.issues.join(", "));
  const refuseIfc = cappedFixture(2);
  const refusal = await accountProposal(refuseIfc, true);
  assert(refusal.account.complete, refusal.account.issues.join(", "));
  assert.equal(refusal.account.counts.refused, 1);
  save("capped.source.ifc", capIfc);
  save("capped.receipt.json", cap.report);
  save("refused.source.ifc", refuseIfc);
  save("refused.receipt.json", refusal.report);
  report.capped = cap.account;
  report.refused = refusal.account;
  save("report.json", { ...report, artifacts });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dir = process.argv[2];
    if (!dir) throw new Error("Expected one new evidence directory, then optional IFC input paths");
    await generate(dir, process.argv.slice(3));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
