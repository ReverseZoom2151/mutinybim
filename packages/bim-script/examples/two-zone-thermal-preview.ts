// SPDX-License-Identifier: Apache-2.0
/** Two synthetic assemblies with reference loads and compiled input. Preview only unless approved. */
import { building, defineScript, documents, equipment, mechanical, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const point = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const levelId = "thermal-preview-level";
const cases = [
  { id: "studio", name: "Synthetic Studio", x: 400, w: 26, d: 18, h: 10, occupants: 4, lighting: 0.55, plug: 0.5,
    domain: "duct", systemKind: "supply_air", size: routes.rect(units.in(12), units.in(8)) },
  { id: "equipment-room", name: "Synthetic Equipment Room", x: 460, w: 40, d: 26, h: 13, occupants: 1, lighting: 0.45, plug: 2.4,
    domain: "pipe", systemKind: "chilled_water_supply", size: routes.pipe(units.in(2), "steel") },
] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["zone", "space"], calc: ["mech.thermal_design_day_loads", "mech.building_envelope_summary"] },
  parameters: {},
  run(ctx) {
    const sourceRevision = ctx.model.revision;
    if (ctx.model.levels().some((level) => level.id === levelId)) {
      ctx.report("Synthetic thermal preview", { sourceRevision, status: "fixture_already_present" });
      return;
    }
    const level = building.level(ctx, { id: levelId, name: "Synthetic Thermal Preview", elevation: ft(60), buildingStory: true });
    const selections = cases.map((spec, i) => {
      const o = 300;
      const outline = [point(spec.x, o), point(spec.x + spec.w, o), point(spec.x + spec.w, o + spec.d), point(spec.x, o + spec.d)];
      const prefix = `thermal-preview-${spec.id}`;
      building.walls(ctx, { level, points: outline, closed: true, thickness: units.in(6), height: ft(spec.h) });
      const spaceId = building.space(ctx, { id: `${prefix}-space`, level, number: `TH-${i + 1}`, name: spec.name,
        outline, ceilingHeight: ft(spec.h), occupants: spec.occupants });
      const typeId = `${prefix}-placeholder-type`;
      const placeholder = parts.part(spec.name + " placeholder", { type: "Synthetic", category: "mechanical_equipment" });
      placeholder.box({ length: ft(3 + i), width: ft(2), height: ft(2) });
      ctx.edit({ type: "save_part_types", label: spec.name, types: [{ typeId, definition: placeholder.build() }] });
      const unit = equipment.place(ctx, { level, type: typeId, at: point(spec.x + 5, o + 8), mark: `THU-${i + 1}` });
      const zoneId = `${prefix}-zone`;
      ctx.edit({ type: "create_zone", zoneId, name: spec.name, purpose: "thermal", spaceIds: [spaceId], servedBy: unit.id });
      const systemId = `${prefix}-system`;
      const route = routes.along(ctx, { id: prefix, level, domain: spec.domain, size: spec.size,
        system: { id: systemId, kind: spec.systemKind, name: spec.name },
        height: ft(7), points: [point(spec.x + 9, o + 8), point(spec.x + 18, o + 8)] });
      mechanical.setSpaceThermalLoads(ctx, {
        spaceId,
        lightingPowerDensity: units.of("power_per_area", spec.lighting, "W/ft2"),
        plugLoadDensity: units.of("power_per_area", spec.plug, "W/ft2"),
      });
      return { spaceId, zoneId, equipmentId: unit.id, systemId, routeSegmentId: route.segment(1), systemKind: spec.systemKind };
    });

    const caseResults = selections.map((entry) => {
      const load = mechanical.designDayLoads(ctx, { spaceIds: [entry.spaceId], apply: false });
      if (!load.ok || load.spaces.length !== 1 || load.spaces[0]?.spaceId !== entry.spaceId || load.appliedLoadPoints !== 0 ||
          load.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`The reference load did not resolve exactly one preview space: ${entry.spaceId}`);
      }
      return { ...entry, coolingSensibleBtuh: load.coolingSensibleBtuh, coolingLatentBtuh: load.coolingLatentBtuh,
        heatingBtuh: load.heatingTotalBtuh, supplyCfm: load.supplyCfm,
        coolingConditionId: load.spaces[0].peakCoolingConditionId,
        heatingConditionId: load.spaces[0].peakHeatingConditionId, modelContextIssues: load.issues };
    });
    const envelope = mechanical.envelopeSchedule(ctx);
    const previewEpJsonDigest = envelope.simulationBasis?.epJsonDigest;
    if (!envelope.ok || typeof previewEpJsonDigest !== "string") throw new Error("Missing compiled preview input digest.");
    ctx.report("Synthetic thermal preview", {
      sourceRevision, status: "preview_only", level, previewEpJsonDigest, inputScope: "whole_preview_model", referenceMethod: "analytical_design_day",
      externalSolverRan: false, appliedLoadPoints: 0, routes: "open coordination stubs; no equipment connectivity or sizing claimed",
      cases: caseResults,
    });
    const sheet = documents.sheet(ctx, { number: "M-905", name: "Synthetic thermal preview", discipline: "mechanical" });
    ctx.edit({
      type: "create_text_note", itemId: "thermal-preview-review-note", ownerId: sheet, at: { x: 45, y: 120 }, width: 660,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC TWO-ZONE THERMAL PREVIEW", bold: true }] },
        ...caseResults.map((item) => ({ runs: [{ text: `${item.spaceId} · ${item.systemKind} · analytical cooling ${item.coolingSensibleBtuh} sensible and ${item.coolingLatentBtuh} latent Btu/h.` }] })),
        { runs: [{ text: "Reference loads only. This does not rate equipment, prove circuit connections or run EnergyPlus." }] },
      ],
    });
    ctx.note({ publicNote: "Preview synthetic office and equipment-room coordination. The local analytical loads are reference values and do not rate the open mechanical routes." });
    ctx.label("Preview two synthetic zone and system configurations with reference loads");
  },
});
