/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { sha256HexOf } from "@permitzip/bim-kernel";
import { parseScriptOutput } from "@permitzip/bim-script";
import { describeScriptExports, scriptExportManifest } from "../src/scripts/deferred-export";

it("keeps the exact bounded thermal request and only its digest in the edit-preview manifest", () => {
  const request = { target:"thermal.epjson", scope:{ kind:"model" as const }, label:"Reviewed native electric unit",
    nativeElectricUnitEvidence: '{"sourceRef":"not-shown-on-the-approval-card"}' };
  const output = (exports: readonly unknown[]) => ({ kind:"edits", label:"Witness", steps:0, batches:[], exports });
  expect(parseScriptOutput(output([request]))).toMatchObject({ exports: [request] });
  const manifest = scriptExportManifest({ project_id:"local", model_id:"demo" }, "edits", 4, [request]);
  expect(manifest.files[0]?.options).toEqual({ native_electric_evidence_sha256: sha256HexOf(request.nativeElectricUnitEvidence) });
  expect(JSON.stringify(manifest)).not.toContain("not-shown-on-the-approval-card");
  expect(describeScriptExports([request])[0]).toContain("reviewed native electric unit");
  expect(() => parseScriptOutput(output([{ ...request, target:"ifc" }]))).toThrow(/only supported by thermal.epjson/);
  expect(() => parseScriptOutput(output([{ ...request, nativeElectricUnitEvidence: " ".repeat(4001) }]))).toThrow();
});
