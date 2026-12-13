import { frictionFactor } from "@permitzip/bim-kernel";
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";

/**
 * Head loss through a borefield's ground loop (glycol or water), on the
 * plugin interface: each bore is one U-bend circuit, the bores run in
 * parallel off a supply and return header, so every bore carries the loop
 * flow divided by the bore count, and the header carries it all.
 *
 * The fluid's density and viscosity are inputs, never defaults: a glycol
 * mix's properties change with concentration and temperature, so the person
 * gives the values with where they came from (a manufacturer's sheet, a
 * handbook table, a lab report), and every value this calc prints names
 * that source. Pipe roughness is an input for the same reason.
 */

const G = 9.80665;
const M_PER_FT = 0.3048;
const M3S_PER_GPM = 0.003785411784 / 60;
const PA_PER_PSI = 6894.757293168;

export const GLYCOL_KINDS = ["propylene_glycol", "ethylene_glycol", "water"] as const;
export type GlycolKind = (typeof GLYCOL_KINDS)[number];

const fluidSchema = z
  .object({
    glycol: z.enum(GLYCOL_KINDS).describe("What is mixed with the water: propylene_glycol, ethylene_glycol, or water alone."),
    concentration_pct: z.number().min(0).max(100).describe("Glycol by volume, %. 0 for water alone."),
    fluid_temp_f: z.number().min(-60).max(250).describe("The fluid temperature the density and viscosity were read at, °F (may be below 0 °F)."),
    density_kg_m3: z.number().positive().max(2000).describe("Fluid density at that temperature, kg/m³, from the source named."),
    viscosity_mpa_s: z.number().positive().max(10_000).describe("Dynamic viscosity at that temperature, mPa·s (cP), from the source named."),
    source: z.string().trim().min(3).max(300).describe("Where the density and viscosity came from (a fluid data sheet, a handbook table with its edition, or 'set by <who>')."),
  })
  .strict()
  .refine((f) => (f.glycol === "water") === (f.concentration_pct === 0), { message: "Give concentration_pct 0 for water alone, and above 0 for a glycol mix." });

const headLossInput = z
  .object({
    fluid: fluidSchema,
    flow_gpm: z.number().positive().max(100_000).describe("Total loop flow, gpm."),
    bores: z.number().int().min(1).max(10_000).describe("Bores in parallel; each carries flow_gpm / bores."),
    bore_depth_ft: z.number().positive().max(2000).describe("Depth of each bore, ft. The U-bend circuit is twice this long."),
    u_bend_id_in: z.number().positive().max(12).describe("Inside diameter of the U-bend pipe, inches."),
    roughness_mm: z.number().min(0).max(5).describe("Absolute roughness of the loop pipe, mm, from the pipe maker or a handbook."),
    circuit_extra_ft: z.number().min(0).max(10_000).default(0).describe("Extra developed length in each bore circuit (runout to the header, fittings as equivalent length), ft."),
    header_length_ft: z.number().min(0).max(100_000).default(0).describe("Developed length of supply plus return header carrying the whole flow, ft."),
    header_id_in: z.number().positive().max(48).optional().describe("Inside diameter of the header, inches (needed when header_length_ft is above 0)."),
    allowable_head_ft: z.number().positive().max(1000).optional().describe("The most head the loop may lose, ft of fluid (from the pump selection). Absent: the loss is reported, not checked."),
  })
  .strict()
  .refine((v) => v.header_length_ft === 0 || v.header_id_in !== undefined, { message: "Give header_id_in with header_length_ft." });

export type GroundLoopHeadLossInput = z.input<typeof headLossInput>;

const DARCY: Citation = methodCite("Darcy–Weisbach", "h = f (L/D) v² / 2g, Colebrook friction factor (64/Re when laminar)");
const CONTINUITY: Citation = methodCite("Continuity", "v = Q / A");
const REYNOLDS: Citation = methodCite("Reynolds number", "Re = ρ v D / μ");
const PARALLEL: Citation = methodCite("Parallel bores", "each bore carries the loop flow divided by the bore count");
const fluidCite = (f: z.infer<typeof fluidSchema>): Citation =>
  methodCite("Fluid properties as given", `${f.glycol === "water" ? "water" : `${f.concentration_pct}% ${f.glycol.replace("_", " ")}`} at ${f.fluid_temp_f} °F`, `source: ${f.source}`);
const roughnessCite = (mm: number): Citation => methodCite("Pipe roughness as given", `${mm} mm absolute roughness`);

interface Stretch {
  readonly velocityMps: number;
  readonly re: number;
  readonly f: number;
  readonly headM: number;
}

function stretch(flowM3s: number, idM: number, lengthM: number, roughnessMm: number, densityKgM3: number, viscosityPaS: number): Stretch {
  const area = (Math.PI * idM * idM) / 4;
  const v = flowM3s / area;
  const re = (densityKgM3 * v * idM) / viscosityPaS;
  const f = frictionFactor(re, roughnessMm / 1000 / idM);
  return { velocityMps: v, re, f, headM: (f * (lengthM / idM) * v * v) / (2 * G) };
}

const flowRegime = (re: number): string => (re < 2300 ? "laminar" : re < 4000 ? "transitional" : "turbulent");

export const groundLoopHeadLossCalc = defineCalc({
  id: "mech.ground_loop_head_loss",
  version: "1.0.0",
  domain: "mechanical",
  title: "Ground loop (borefield) head loss",
  summary:
    "Head loss of a borefield loop with glycol or water: bores in parallel, each a U-bend circuit twice the bore depth, plus a header carrying the whole flow. Darcy–Weisbach with Colebrook, using the density, viscosity and pipe roughness the person gives (each with its source). Checks the total against an allowable head when one is given; otherwise reports it unchecked.",
  codeFamily: null,
  needsModel: false,
  input: headLossInput,
  example: {
    fluid: { glycol: "propylene_glycol", concentration_pct: 35, fluid_temp_f: 30, density_kg_m3: 1040, viscosity_mpa_s: 8, source: "set by the designer for this example" },
    flow_gpm: 12,
    bores: 2,
    bore_depth_ft: 375,
    u_bend_id_in: 1.3,
    roughness_mm: 0.0015,
  },
  run: (input) => {
    const fluid = input.fluid;
    const mu = fluid.viscosity_mpa_s / 1000;
    const rho = fluid.density_kg_m3;
    const fluidC = fluidCite(fluid);
    const roughC = roughnessCite(input.roughness_mm);
    const perBoreGpm = input.flow_gpm / input.bores;
    const circuitFt = 2 * input.bore_depth_ft + input.circuit_extra_ft;
    const bore = stretch(perBoreGpm * M3S_PER_GPM, input.u_bend_id_in * 0.0254, circuitFt * M_PER_FT, input.roughness_mm, rho, mu);
    const header = input.header_length_ft > 0 && input.header_id_in !== undefined ? stretch(input.flow_gpm * M3S_PER_GPM, input.header_id_in * 0.0254, input.header_length_ft * M_PER_FT, input.roughness_mm, rho, mu) : null;
    const totalHeadFt = (bore.headM + (header?.headM ?? 0)) / M_PER_FT;
    const totalPsi = (rho * G * (bore.headM + (header?.headM ?? 0))) / PA_PER_PSI;
    const allowable = input.allowable_head_ft;
    const check = allowable === undefined ? "not checked" : totalHeadFt <= allowable + 1e-9 ? "within" : "over";
    const lossCite = [DARCY, fluidC, roughC];
    const values: CalcValue[] = [
      { key: "density_kg_m3", label: "Fluid density used", value: rho, unit: "kg/m3", cite: [fluidC] },
      { key: "flow_per_bore_gpm", label: "Flow in each bore", value: round(perBoreGpm, 3), unit: "gpm", cite: [PARALLEL] },
      { key: "bore_velocity_fps", label: "Velocity in the U-bend", value: round(bore.velocityMps / M_PER_FT, 3), unit: "fps", cite: [CONTINUITY] },
      { key: "bore_reynolds", label: "Reynolds number in the U-bend", value: Math.round(bore.re), unit: null, cite: [REYNOLDS, fluidC] },
      { key: "bore_flow_regime", label: "Flow in the U-bend", value: flowRegime(bore.re), unit: null, cite: [REYNOLDS, fluidC] },
      { key: "bore_head_ft", label: "Head lost in one bore circuit", value: round(bore.headM / M_PER_FT, 3), unit: "ft", cite: lossCite },
      { key: "header_head_ft", label: "Head lost in the header", value: header ? round(header.headM / M_PER_FT, 3) : 0, unit: "ft", cite: header ? lossCite : [] },
      { key: "total_head_ft", label: "Loop head loss", value: round(totalHeadFt, 3), unit: "ft", cite: lossCite },
      { key: "total_psi", label: "Loop pressure drop", value: round(totalPsi, 3), unit: "psi", cite: lossCite },
      { key: "allowable_head_ft", label: "Allowable head", value: allowable ?? null, unit: "ft", cite: [] },
      { key: "head_check", label: "Head check", value: check, unit: null, cite: lossCite },
    ];
    const steps: CalcStep[] = [
      { label: "Fluid", detail: `${rho} kg/m³ and ${fluid.viscosity_mpa_s} mPa·s at ${fluid.fluid_temp_f} °F, from: ${fluid.source}`, cite: [fluidC] },
      { label: "Bore circuit", detail: `${input.bores} bores in parallel at ${round(perBoreGpm, 3)} gpm each; circuit ${round(circuitFt, 1)} ft (2 × ${input.bore_depth_ft} ft${input.circuit_extra_ft ? ` + ${input.circuit_extra_ft} ft` : ""}) of ${input.u_bend_id_in}" ID: ${round(bore.velocityMps / M_PER_FT, 2)} ft/s, Re ${Math.round(bore.re)}, f ${round(bore.f, 4)}, ${round(bore.headM / M_PER_FT, 2)} ft`, cite: lossCite },
      ...(header ? [{ label: "Header", detail: `${input.header_length_ft} ft of ${input.header_id_in}" ID at ${input.flow_gpm} gpm: ${round(header.velocityMps / M_PER_FT, 2)} ft/s, Re ${Math.round(header.re)}, ${round(header.headM / M_PER_FT, 2)} ft`, cite: lossCite }] : []),
      { label: "Loop", detail: `${round(totalHeadFt, 2)} ft (${round(totalPsi, 2)} psi)${allowable === undefined ? "; no allowable head given, so not checked" : `; allowable ${allowable} ft: ${check}`}`, cite: lossCite },
    ];
    const issues: CalcIssue[] = [];
    if (bore.re < 4000) issues.push({ severity: "warning", message: `Flow in each bore is ${flowRegime(bore.re)} (Re ${Math.round(bore.re)}). Check the bore flow with the loop designer.`, cite: [REYNOLDS, fluidC] });
    if (check === "over") issues.push({ severity: "error", message: `The loop loses ${round(totalHeadFt, 2)} ft, more than the ${allowable} ft allowed. Add bores, use a larger U-bend or header, or pick a pump with more head.`, cite: lossCite });
    if (check === "not checked") issues.push({ severity: "info", message: "No allowable head was given, so the loss is reported but not checked. Give allowable_head_ft from the pump selection.", cite: [] });
    issues.push({ severity: "info", message: "Fittings count only as the equivalent length given in circuit_extra_ft. Have a licensed engineer review the fluid values and the result.", cite: [] });
    return { values, steps, issues, detail: { bore, header, totalHeadFt, totalPsi, check } };
  },
});

export const GROUND_LOOP_CALCS = [groundLoopHeadLossCalc] as const;
