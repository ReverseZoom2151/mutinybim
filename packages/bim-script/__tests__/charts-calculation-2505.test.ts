// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { gatedRecordFeatures } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { charts, defineScript, runScript, searchReference, sliceModel } from "../src";

installFirstPartyAddOns();
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

describe("charts.calculation and thermal chart sources in bim-script (#2505 PR 6)", () => {
  it("exposes calculation, thermal.unit_ventilation, and thermal.staged_unit through charts.sources and reads values", async () => {
    const showcase = createShowcaseDemoModel();
    let captured:
      | {
          calcValues: ReturnType<typeof charts.values>;
          ventValues: ReturnType<typeof charts.values>;
          stagedValues: ReturnType<typeof charts.values>;
          counts: { calc: number; vent: number; staged: number };
        }
      | undefined;
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      run: (ctx) => {
        ctx.note({ publicNote: "Test live calculation and thermal chart sources" });
        const all = charts.sources(ctx);
        const calc = all.find((s) => s.id === "calculation");
        const vent = all.find((s) => s.id === "thermal.unit_ventilation");
        const staged = all.find((s) => s.id === "thermal.staged_unit");
        if (!calc || !vent || !staged) throw new Error("Missing expected chart sources");

        const calcChoice = calc.choices.find((c) => {
          try {
            const id = charts.create(ctx, {
              name: "Calc Test Chart",
              data: charts.calculation(String(c.params.blockId)),
              layers: [{ mark: "bar", fields: { x: "label", y: "value" }, aggregate: "sum" }],
            });
            return id.length > 0;
          } catch {
            return false;
          }
        });
        const ventChoice = vent.choices.find((c) => c.params.show === "co2");
        const stagedChoice = staged.choices.find((c) => c.params.show === "temperature");
        if (!calcChoice || !ventChoice || !stagedChoice) {
          throw new Error("Missing expected choices on Showcase");
        }

        const ventId = charts.create(ctx, {
          name: "Vent CO2 Chart",
          data: { source: "thermal.unit_ventilation", params: ventChoice.params },
          layers: [{ mark: "line", fields: { x: "hour", y: "co2", series: "series" } }],
        });
        const stagedId = charts.create(ctx, {
          name: "Staged Temp Chart",
          data: { source: "thermal.staged_unit", params: stagedChoice.params },
          layers: [{ mark: "line", fields: { x: "hour", y: "temperature", series: "series" } }],
        });

        captured = {
          calcValues: charts.values(ctx, "Calc Test Chart"),
          ventValues: charts.values(ctx, ventId),
          stagedValues: charts.values(ctx, stagedId),
          counts: { calc: calc.choices.length, vent: vent.choices.length, staged: staged.choices.length },
        };
        ctx.report("results", captured);
      },
    });

    const slice = sliceModel(showcase, script.manifest.reads, [], features);
    const result = await runScript(script, { slice, values: {}, scriptHash: "sha256:calc-thermal-charts" });
    expect(result.kind).toBe("edits");
    if (result.kind !== "edits") return;
    expect(captured).toBeDefined();
    if (!captured) return;
    expect(captured.counts.calc).toBeGreaterThan(0);
    expect(captured.counts.vent).toBeGreaterThanOrEqual(2);
    expect(captured.counts.staged).toBeGreaterThanOrEqual(3);
    expect(captured.calcValues.series[0]?.points.length).toBeGreaterThan(0);
    expect(captured.ventValues.x.unit).toBe("h");
    expect(captured.ventValues.series.length).toBeGreaterThanOrEqual(2);
    expect(captured.stagedValues.y.unit).toBe("degF");
    expect(captured.stagedValues.series[0]?.points.length).toBeGreaterThan(0);
  });

  it("discovers charts.calculation via natural reference search", () => {
    const hits = searchReference("chart a calculation");
    expect(hits.slice(0, 3).map((h) => h.name)).toContain("charts.calculation");
  });
});
