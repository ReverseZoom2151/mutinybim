// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { round } from "@permitzip/bim-calc";
import { nominalSizeText, unitSystemOf, pipeSegmentOf, type ElementId, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { DEFAULT_MAX_FRICTION_FT_PER_100FT, defaultMaxVelocityFps } from "@permitzip/bim-pack-mechanical";
import { sizeHydronicSystem, type PipeSizeProposal } from "../calc/plumbing/system-sizing";

/**
 * Heating and chilled water pipe sizing as a live calculation block: what `plumbing.size_system` finds on one
 * drawn supply or return, on the sheet beside its plan. The flow at the plant, how friction was figured and at
 * what water temperature, the friction limit, and the pipes smaller or larger than their flow needs and those it
 * couldn't size. It passes only when no pipe is too small and every pipe was sized: unknown is never a pass.
 *
 * No plumbing code sizes this pipe, so the sheet reads none. No pump head either: that is the loop's.
 */

export const HYDRONIC_PIPE_SIZING_TEMPLATE_ID = "plumbing.hydronic_pipe_sizing";

function systemOf(model: Pick<ModelState, "elements">, id: string): MepSystem | null {
  const el = model.elements[id];
  if (el?.kind === "mep_system") return el;
  const seg = pipeSegmentOf(model.elements, id);
  const sys = seg ? model.elements[seg.systemId] : undefined;
  return sys?.kind === "mep_system" ? sys : null;
}

export function hydronicPipeSizingSpec(model: Pick<ModelState, "elements">, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  if (!request.subjectId) return { refused: "Pick the heating or chilled water system this sheet sizes" };
  const system = systemOf(model, request.subjectId);
  if (!system) return { refused: "Heating and chilled water pipe sizing needs a pipe system" };
  const reads = new Set<ElementId>();
  const outcome = sizeHydronicSystem(model as ModelState, system.id, reads);
  if (!outcome.ok) return { refused: outcome.reason };
  const sizing = outcome.sizing;
  const basis = sizing.hydronic;
  const undersized = sizing.proposals.filter((p) => p.change === "up");
  const oversized = sizing.proposals.filter((p) => p.change === "down");
  const unsized = sizing.findings.filter((f) => f.code === "no_size_fits" || f.code === "not_sized_here" || (f.code === "walk" && f.severity === "error"));
  const notChecked = unsized.length + (sizing.proposals.length === 0 ? 1 : 0);
  const metric = unitSystemOf(model as ModelState) === "metric";
  const listed = (items: readonly PipeSizeProposal[]) => items.slice(0, 4).map((p) => {
    if (!metric) return `${p.label} ${p.current ?? "?"}" to ${p.proposed}"`;
    const size = pipeSegmentOf(model.elements, p.segmentId)?.size;
    // Use the actual product's designation. Some metric pipes are labelled by outside diameter, not DN.
    if (size?.shape !== "pipe") return `${p.segmentId}: NPS ${p.current ?? "?"} to NPS ${p.proposed}`;
    const proposed = { ...size, nominalMm: convert(p.proposedIn, "in", "mm") };
    return `${p.segmentId}: ${nominalSizeText(size, "metric")} to ${nominalSizeText(proposed, "metric")}`;
  }).join(", ");
  const temp = basis?.waterTempF;
  const water = temp === undefined ? "unknown temperature" : metric ? `${round(convert(temp, "degF", "degC"), 1)} °C` : `${temp} °F`;
  const method = basis?.frictionMethod === "hazen_williams" ? "Hazen-Williams, C by material" : `Darcy-Weisbach (Colebrook), water at ${water}`;
  // The ratio of head to run has the same value in both systems.
  const head = metric ? "m" : "ft";
  const speed = (inches: number) => {
    const fps = defaultMaxVelocityFps(inches);
    return metric ? `${round(convert(fps, "ft/s", "m/s"), 3)} m/s` : `${fps} ft/s`;
  };
  const velocity = basis?.velocityLimitFrom === "system" ? "the system's" : basis?.velocityLimitFrom === "project" ? "the project's"
    : `${speed(2)} to NPS 2, ${speed(3)} to NPS 3, ${speed(4)} above`;

  const inputs: CalcSheetInput[] = [
    { key: "flow", label: "Flow at the plant", unit: metric ? "L/s" : "gpm", bind: { from: "typed", value: metric ? convert(sizing.totalLoad, "gpm", "L/s") : sizing.totalLoad }, basis: "The most any pipe carries: what the coils it serves draw" },
    { key: "pipes", label: "Pipes sized", unit: "ea", bind: { from: "typed", value: sizing.proposals.length }, basis: `Each the smallest listed size of its own product. Friction by ${method}${basis?.frictionMethodFrom === "default" ? " (the default)" : ""}` },
    { key: "max_friction", label: "Friction limit", unit: `${head}/100 ${head}`, bind: { from: "typed", value: basis?.maxFrictionFtPer100Ft ?? 0 }, basis: basis?.maxFrictionFrom === "project" ? "The project's setting" : "The default of Mechanical's pump head calculation" },
    { key: "undersized", label: "Pipes smaller than their flow needs", unit: "ea", bind: { from: "typed", value: undersized.length }, basis: undersized.length > 0 ? listed(undersized) : "None" },
    { key: "oversized", label: "Pipes larger than their flow needs", unit: "ea", bind: { from: "typed", value: oversized.length }, basis: oversized.length > 0 ? listed(oversized) : "None" },
    { key: "not_checked", label: "Pipes not sized", unit: "ea", bind: { from: "typed", value: notChecked }, basis: notChecked > 0 ? (unsized[0]?.message ?? `No pipe on ${system.name} has a flow`) : "None" },
  ];

  return {
    template: HYDRONIC_PIPE_SIZING_TEMPLATE_ID,
    title: `Heating and chilled water pipe sizing: ${system.name}`,
    inputs,
    reads: [...reads],
    lookups: [],
    steps: [{ key: "passes", label: "Pipe sizing passes (1=yes, 0=no)", formula: "{undersized} + {not_checked} <= 0", unit: "1" }],
    checks: [],
    citations: [
      {
        section: "ASHRAE Handbook—Fundamentals, Ch. 22 (pipe sizing)",
        note: `Each pipe within ${basis?.maxFrictionFtPer100Ft ?? DEFAULT_MAX_FRICTION_FT_PER_100FT} ${head} of head per 100 ${head} and its velocity limit by size (${velocity}). PermitZIP design defaults: verify them for the project.`,
      },
    ],
    result: { key: "passes", label: "Pipe sizing passes (1=yes, 0=no)" },
  };
}

export const HYDRONIC_PIPE_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: HYDRONIC_PIPE_SIZING_TEMPLATE_ID,
  label: "Heating and chilled water pipe sizing",
  discipline: "mechanical",
  subjectKinds: ["mep_system"],
  build: (model, request) => hydronicPipeSizingSpec(model, request),
  // A new branch or the first run of a previously empty system isn't in the prior walk.
  additionalReads: (model, request) => {
    const systemId = request.subjectId && systemOf(model, request.subjectId)?.id;
    return (el) => !!systemId && (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === systemId;
  },
};
