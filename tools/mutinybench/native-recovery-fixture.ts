// SPDX-License-Identifier: Apache-2.0
import { readIfcSource } from "@permitzip/bim-ifc";
import type { ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { IfcText } from "../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch } from "../../services/bim-authority/src/import/land";
import { sha256Bytes, sha256Value } from "./run-evidence";
import type { PartialImportProof } from "./source-recovery";

export const IMPORT_SOURCE_ID = "benchmark-synthetic-studio-export";
export const CONVERTED_WALL = "Studio crosswall";
export const LINKED_WALL = "Unbuildable guide stub";

/** Not a scenario copied from a benchmark. These are two original, synthetic walls in millimetres. */
export function partialStudioIfc(): string {
  const file = IfcText.start("mm");
  file.storey("Level 1", 0);
  file.wall("Level 1", CONVERTED_WALL, [500, 3000], 4550, 170, 2750);
  file.wall("Level 1", LINKED_WALL, [1550, 6700], 50, 50, 2750);
  return file.text();
}

export async function buildPartialStudio(main: ModelState): Promise<{ model: ModelState; proof: PartialImportProof; ifc: string }> {
  const ifc = partialStudioIfc();
  const host = await InMemoryBranchHost.start(main);
  const source = readIfcSource(ifc, { sourceId: IMPORT_SOURCE_ID, label: "Synthetic studio export", disciplines: ["architecture"], collectObjectEvidence: true });
  const result = await landImportOnBranch({
    createBranch: (input) => host.registry.create({ baseModelId: main.modelId, ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const branch = await host.open(id);
      if (!branch) throw new Error("The synthetic IFC import branch was not served.");
      return branch.sequencer;
    },
  }, { main, source, referenceId: IMPORT_SOURCE_ID, sourceKey: "fixture-r02", branchName: "Synthetic import review",
    actor: { id: "benchmark-fixture-reviewer", name: "Synthetic Reviewer", kind: "human" } });
  if (result.status !== "done" || result.landed !== 1 || result.report.stayLinked !== 1) throw new Error("The synthetic fixture did not land just one native wall.");
  const branch = await host.open(result.branch.modelId);
  const model = await branch?.store.head();
  const converted = result.report.objectEvidence?.rows.find((row) => row.name === CONVERTED_WALL);
  const linked = result.report.objectEvidence?.rows.find((row) => row.name === LINKED_WALL);
  const unchanged = sha256Value(await host.main.store.head()) === sha256Value(main);
  if (!model || !unchanged || converted?.outcome !== "converted" || linked?.outcome !== "linked" || !model.elements[converted.elementId]) {
    throw new Error("The completed partial authority result did not match the two reviewed source objects.");
  }
  // The trace runner serves a copy of the authority branch's accepted head as a local fixture.
  // It is not a real branch connection or a substitute for the authority's publish/apply permission.
  return { model: { ...model, modelId: "studio-import-review-fixture" }, ifc,
    proof: { source_sha256: sha256Bytes(ifc), reference_id: IMPORT_SOURCE_ID, authority_proposal_model_id: result.branch.modelId, initial_revision: main.revision,
    branch_revision: model.revision, main_unchanged: unchanged,
    converted: { name: CONVERTED_WALL, source_id: converted.sourceId, element_id: converted.elementId },
    linked: { name: LINKED_WALL, source_id: linked.sourceId, reason: linked.reason } } };
}
