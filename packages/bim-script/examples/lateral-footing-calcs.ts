// SPDX-License-Identifier: Apache-2.0
/**
 * Lateral and footing calcs: seismic base shear, wind pressure, diaphragm and
 * shear wall forces, then a footing's bearing capacity and settlement, all
 * with `ctx.calc`. Nothing in the model changes.
 *
 * Every number from a code table, a hazard map or a soil report goes in with
 * its source (`{ value, source }`); the calcs build none in. These values are
 * synthetic: put in the project's own, and have a licensed engineer check the
 * inputs and the results. A value the calc couldn't work out comes back null
 * with a "Not checked" warning, never zero.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- lateral-footing-calcs`.
 */
import { defineScript } from "@permitzip/bim-script";

const site = (value: number) => ({ value, source: "Synthetic site value (use the project's hazard report)" });
const table = (value: number, where: string) => ({ value, source: `${where} (example value)` });
const soil = (value: number) => ({ value, source: "Synthetic soil value (use the project's geotechnical report)" });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    /** Runs one calc and keeps the values asked for, with their units; refuses in plain words. */
    const calc = (id: string, inputs: unknown, keys: readonly string[]) => {
      const res = ctx.calc({ calc: id, inputs });
      if (!res.ok) throw new Error(res.reason);
      const picked = Object.fromEntries(keys.map((k) => {
        const v = res.run.values.find((x) => x.key === k);
        return [k, v ? `${v.value ?? "not checked"}${v.value !== null && v.unit ? ` ${v.unit}` : ""}` : "missing"];
      }));
      return { ...picked, warnings: res.run.issues.filter((i) => i.severity !== "info").map((i) => i.message) };
    };

    // ASCE 7-22 §12.8: V = Cs·W. Ta = Ct·hn^x for a 60 ft steel moment frame.
    const seismic = calc("struct.asce7_seismic_base_shear", {
      sds_g: site(1.0), sd1_g: site(0.6), s1_g: site(0.5), tl_s: site(8),
      r: table(8, "ASCE 7-22 Table 12.2-1"), ie: table(1.0, "ASCE 7-22 Table 1.5-2"),
      hn_ft: 60, ct: table(0.028, "ASCE 7-22 Table 12.8-2"), x: table(0.8, "ASCE 7-22 Table 12.8-2"), w_kip: 2000,
    }, ["t", "cs", "cs_governs", "base_shear"]);

    // ASCE 7-22 Ch. 27: qh and the windward and leeward wall pressures.
    const wind = calc("struct.asce7_wind_mwfrs_directional", {
      v_mph: site(115), kd: table(0.85, "ASCE 7-22 Table 26.6-1"), kzt: table(1, "ASCE 7-22 §26.8"), ke: table(1, "ASCE 7-22 Table 26.9-1"),
      g: table(0.85, "ASCE 7-22 §26.11"), h_ft: 30, kh: table(0.98, "ASCE 7-22 Table 26.10-1"), gcpi: table(0.18, "ASCE 7-22 Table 26.13-1"),
      surfaces: [
        { name: "Windward wall", cp: table(0.8, "ASCE 7-22 Figure 27.3-1"), at: "z" },
        { name: "Leeward wall", cp: table(-0.5, "ASCE 7-22 Figure 27.3-1"), at: "h" },
      ],
    }, ["qh", "p_windward_wall_30ft_neg_gcpi", "p_leeward_wall_30ft_pos_gcpi"]);

    // The roof diaphragm between two wall lines, and one wall line's hold-downs. No capacity is given: not checked.
    const diaphragm = calc("struct.diaphragm_shear", { force_lbf: 24000, span_ft: 60, depth_ft: 30 }, ["unit_shear", "chord_force", "utilisation"]);
    const wall = calc("struct.shear_wall_unit_shear", {
      shear_lbf: 12000, height_ft: 12, segments: [{ label: "Grid 1, north", length_ft: 15 }, { label: "Grid 1, south", length_ft: 15 }],
      holddown_inset_in: 3, dead_load_plf: 300, dead_load_factor: table(0.6, "ASCE 7-22 §2.4.1, 0.6D + 0.6W"),
    }, ["unit_shear", "segment_1_holddown"]);

    // A 6 ft square pad 3 ft down: bearing, then settlement of the clay below and of the sand.
    const bearing = calc("struct.geo_bearing_capacity_general", {
      n_gamma: "vesic_1973", shape: "rectangular", width_ft: 6, length_ft: 6, depth_ft: 3,
      friction_angle_deg: soil(30), cohesion_psf: soil(0), unit_weight_above_pcf: soil(120), unit_weight_below_pcf: soil(120),
      load_inclination_deg: 0, factor_of_safety: soil(3), applied_pressure_psf: 2360,
    }, ["ultimate", "allowable_gross", "utilisation"]);
    const consolidation = calc("struct.geo_consolidation_settlement", {
      footing: { shape: "rectangular", width_ft: 6, length_ft: 6 }, net_pressure_psf: 2000, distribution: "boussinesq_center", base_effective_stress_psf: 360,
      layers: [
        { label: "Sand", thickness_ft: 4, effective_unit_weight_pcf: 120, soil: { kind: "granular" } },
        { label: "Clay", thickness_ft: 10, effective_unit_weight_pcf: 60, soil: { kind: "clay", cc: 0.3, cr: 0.05, e0: 0.9, ocr: 1.2, source: "Synthetic lab values (use the project's consolidation tests)" } },
      ],
    }, ["layer_2_stress_increase", "total_settlement"]);
    const immediate = calc("struct.geo_immediate_settlement", {
      net_pressure_psf: 2000, width_ft: 6, elastic_modulus_ksf: soil(300), poisson_ratio: soil(0.3),
      influence_factor: table(1.12, "Flexible square footing, centre, for width B: your reference's chart"),
    }, ["settlement", "utilisation"]);

    ctx.report("Lateral and footing calcs (needs licensed review)", { seismic, wind, diaphragm, wall, bearing, consolidation, immediate });
  },
});
