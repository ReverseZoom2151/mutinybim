// SPDX-License-Identifier: Apache-2.0
import { building, checks, defineScript, routes, units, type CommissioningPlan } from "@permitzip/bim-script";

const systemId = "sample-handover-supply";
const routeId = "sample-handover-route";
const first = `${routeId}-s1`, second = `${routeId}-s2`;
const scope = "sample-system";
const discipline = "building-services";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(systemId)) {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      routes.along(ctx, { id: routeId, level, domain: "duct", size: routes.rect(units.mm(300), units.mm(250)),
        system: { id: systemId, kind: "supply_air", name: "Sample handover supply" }, height: units.mm(2_800),
        points: [{ x: units.mm(14_000), y: units.mm(14_000) }, { x: units.mm(19_000), y: units.mm(14_000) },
          { x: units.mm(19_000), y: units.mm(19_000) }] });
      ctx.note({ publicNote: "Build a synthetic system for the separate saved-revision commissioning review." });
      ctx.label("Create sample commissioning routes, then rerun the report on the saved model");
      return;
    }
    const revision = ctx.model.revision;
    const plan: Omit<CommissioningPlan, "modelId"> = { id: "sample-handover", modelRevision: revision, systems: [{ id: scope,
      label: "Supply handover", target: { kind: "routed-system", systemId, anchorRunIds: [first] },
      components: [{ elementId: first, discipline }, { elementId: second, discipline }],
      tests: [{ id: "witnessed-run", label: "Witnessed first run", componentIds: [first], discipline }],
      manuals: [{ id: "maintenance", label: "Current maintenance manual", componentId: first, purpose: "maintain", discipline }],
    }] };
    // Fixture document references only. In a real handover pin the actual original files.
    const base = { system: scope, modelRevision: revision };
    const report = checks.commissioningHandover(ctx, plan, {
      installations: [
        { ...base, id: "sample-inspection", componentId: first, assetTag: "R-101", inspectionRef: "field-check-1", source: {
          sourceId: "inspection.pdf", version: "1", sha256: "1".repeat(64), recordedBy: "installer", date: "2026-03-01", kind: "installation-record" } },
        { ...base, id: "sample-warranty", componentId: second, assetTag: "R-102", inspectionRef: "vendor-document", source: {
          sourceId: "warranty.pdf", version: "1", sha256: "2".repeat(64), recordedBy: "supplier", date: "2026-03-01", kind: "warranty" } },
      ],
      tests: [{ ...base, id: "sample-test", testId: "witnessed-run", outcome: "pass", methodRef: "test-method-1", installations: ["sample-inspection"], source: {
        sourceId: "test.pdf", version: "1", sha256: "3".repeat(64), recordedBy: "tester", date: "2026-03-02", kind: "test-report" } }],
    });
    ctx.report("Commissioning handover evidence", report);
  },
});
