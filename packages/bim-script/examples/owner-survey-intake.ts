// SPDX-License-Identifier: Apache-2.0
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const headwall = "owner-demo-headwall";
const source = { id: "synthetic-survey-layout", revision: "r1", digest: "sha512:" + "a".repeat(128) };
const datum = { crs: "LOCAL:1001", horizontal: "Local grid A", vertical: "Local vertical A" };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(headwall)) {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.m(0) });
      building.setSiteCrs(ctx, { crsCode: datum.crs, horizontalDatum: datum.horizontal, verticalDatum: datum.vertical, linearUnit: "m",
        benchmarks: [{ id: "BM-control", name: "Synthetic benchmark", easting: units.m(10), northing: units.m(5), elevation: units.m(1.5) }] });
      const type = parts.part("Headwall-style control", { type: "Synthetic marker", category: "pipe_accessory" });
      type.box({ length: units.m(1), width: units.m(0.35), height: units.m(1.1) });
      ctx.edit({ type: "save_part_types", label: "Synthetic owner review marker", types: [{ typeId: "example.owner.headwall-control", definition: type.build() }] });
      equipment.place(ctx, { id: headwall, level, type: "example.owner.headwall-control", at: { x: units.m(12), y: units.m(8) }, height: units.m(2.15), mark: "HW-A" });
      ctx.note({ publicNote: "Create a synthetic benchmark and headwall-style marker for a separately saved owner intake review." });
      ctx.label("Create a synthetic site and headwall-style marker, then rerun the owner intake review");
      return;
    }
    // The sample source values are declared in metres. Only the current saved model is compared.
    const report = checks.ownerSurveyIntake(ctx, {
      format: "mutiny-owner-survey-intake-v1", source, purpose: "owner-feasibility-review", audience: "owner",
      horizontal: { crs: datum.crs, datum: datum.horizontal, unit: "m" }, vertical: { datum: datum.vertical, unit: "m" },
      tolerancesMm: { horizontal: 5, vertical: 5 },
      controls: [
        { target: { kind: "benchmark", id: "BM-control" }, easting: 10, northing: 5, elevation: 1.5 },
        { target: { kind: "part-insertion", id: headwall }, easting: 12, northing: 8, elevation: 2.15 },
      ],
      observations: [{ role: "survey", state: "pending" }, { role: "engineering", state: "pending" }],
    });
    ctx.report("Owner survey intake, disclosed evidence only", report);
  },
});
