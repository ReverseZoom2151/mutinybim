// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalJson, END_INVERT_KEY, START_INVERT_KEY, VERTICAL_OFFSET_KEY, type MepSystem, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import { UTILITY_SERVICE, type reviewCadUtilityRevision } from "@permitzip/bim-pack-civil";
import type { MutinyIo } from "./cli";
import { modelFileText } from "./model-file";

const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);
const precise = (left: number, right: number) => Math.abs(left - right) <= 0.001 + 1e-9;
const round = (n: number) => Math.round(n * 1000) / 1000;

export function assertSiteDrainMinimum(system: MepSystem, nominalMm: number, inPerFt: number): number | null {
  if (system.systemKind === UTILITY_SERVICE.water) return null;
  const nominalIn = nominalMm / 25.4;
  const bands = system.design?.pipe?.slopes;
  const sorted = [...(bands ?? [])].sort((a, b) => a.maxNominalIn - b.maxNominalIn);
  if (!sorted.length || sorted.some((band, i) => !Number.isFinite(band.maxNominalIn) || !Number.isFinite(band.inPerFt) ||
    band.maxNominalIn <= 0 || band.inPerFt <= 0 || (i > 0 && band.maxNominalIn === sorted[i - 1]!.maxNominalIn))) {
    throw new Error("The project must record a valid minimum-slope table for this site drain before adopting CAD elevations.");
  }
  const band = sorted.find((entry) => nominalIn <= entry.maxNominalIn);
  if (!band) throw new Error("The recorded minimum-slope table does not cover this pipe size.");
  if (inPerFt + 1e-9 < band.inPerFt) throw new Error("The surveyed pipe is flatter than the minimum slope recorded on the project system.");
  return band.inPerFt;
}

type Review = ReturnType<typeof reviewCadUtilityRevision>;
function pitchPlan(model: ModelState, review: Review, segmentId: string, basisSha512: string) {
  const seg = Object.hasOwn(model.elements, segmentId) ? model.elements[segmentId] : undefined;
  const row = review.rows.find((row) => row.segmentId === segmentId);
  if (!row || seg?.kind !== "run_segment") throw new Error("Select a pipe named in the exact CAD review basis.");
  if (seg.links.start || seg.links.end || seg.branches.length || ("locked" in seg && seg.locked === true)) throw new Error("Only an unlocked straight pipe with two open ends and no hosted branches can use this pitch update.");
  const { baseline, revised } = row;
  if (baseline.state !== "compared" || revised.state !== "compared") throw new Error("Both revisions need one comparable 3D vector. Resolve missing or split survey lines first.");
  if (![...baseline.endpointHorizontalDeltaMm, ...revised.endpointHorizontalDeltaMm, ...baseline.endpointInvertDeltaMm].every((n) => precise(n, 0))) {
    throw new Error("The baseline must match the saved endpoints and the revised line must keep their plan position. Review the conflict manually.");
  }
  if ([...baseline.endpointCoverMm, ...revised.endpointCoverMm].some((n) => n === null)) throw new Error("Both endpoints need ground evidence from the selected surface.");
  const targetInverts = [round(revised.startAtInvertMm[2]), round(revised.endAtInvertMm[2])] as const;
  const level = model.elements[seg.levelId];
  if (level?.kind !== "level") throw new Error("The saved pipe level cannot be read.");
  const offset = seg.values?.[VERTICAL_OFFSET_KEY] ?? 0;
  if (typeof offset !== "number") throw new Error("The saved pipe offset cannot be read.");
  const projectBase = level.elevationMm + offset - row.outsideDiameterMm / 2;
  if (!precise(seg.start.z + projectBase, row.native.startAtInvertMm[2]) || !precise(seg.end.z + projectBase, row.native.endAtInvertMm[2])) {
    throw new Error("The saved geometry and recorded inverts disagree. Review the conflict manually.");
  }
  const old = [seg.start.z, seg.end.z] as const;
  const targetZ = [round(targetInverts[0] - projectBase), round(targetInverts[1] - projectBase)] as const;
  const anchor = precise(targetZ[0], old[0]) ? "start" : precise(targetZ[1], old[1]) ? "end" : null;
  if (!anchor || (precise(targetZ[0], old[0]) && precise(targetZ[1], old[1]))) throw new Error("A pitch update needs one retained endpoint and one changed elevation.");
  const flow = targetZ[0] >= targetZ[1] ? "toward_end" : "toward_start";
  if (row.serviceKind !== UTILITY_SERVICE.water && (seg.end.z - seg.start.z) * (targetZ[1] - targetZ[0]) < 0) {
    throw new Error("This revision reverses the saved drainage fall. Review flow direction manually.");
  }
  const upstream = flow === "toward_end" ? "start" : "end";
  const length = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  const inPerFt = Math.abs(targetZ[1] - targetZ[0]) / length * 12;
  const system = model.elements[seg.systemId];
  if (system?.kind !== "mep_system" || seg.size.shape !== "pipe") throw new Error("Cannot read the native pipe system or size.");
  const minimumInPerFt = assertSiteDrainMinimum(system, seg.size.nominalMm, inPerFt);
  const scope = {
    schema: "civil.cad-utility-pitch-plan/v1", modelId: model.modelId, revision: model.revision, segmentId, segmentVersion: seg.version,
    nativeSha512: review.nativeSha512, baselineSha512: review.baselineSha512, revisedSha512: review.revisedSha512, basisSha512,
    nativeAtInvertMm: [row.native.startAtInvertMm, row.native.endAtInvertMm],
    revisedAtInvertMm: [revised.startAtInvertMm, revised.endAtInvertMm], anchor, targetZ, targetInverts,
    beforeCoverMm: baseline.endpointCoverMm, revisedCoverMm: revised.endpointCoverMm,
    flow, inPerFt, minimumInPerFt,
  };
  return { scope, seg, keep: anchor === upstream ? "upstream" as const : "downstream" as const };
}

function geometryMatch(saved: RunSegment, original: RunSegment, zs: readonly [number, number]) {
  return saved.start.x === original.start.x && saved.end.x === original.end.x && saved.start.y === original.start.y && saved.end.y === original.end.y &&
    precise(saved.start.z, zs[0]) && precise(saved.end.z, zs[1]);
}

const unchangedPipeFields = ({ start: _start, end: _end, values: _values, version: _version, authoredRev: _authoredRev, ...rest }: RunSegment) => rest;

export async function runCadUtilityEdit(model: ModelState, review: Review, segmentId: string, basisSha512: string, io: MutinyIo,
  approval: { readonly hash: string; readonly destination: string } | null): Promise<number> {
  const { scope, seg, keep } = pitchPlan(model, review, segmentId, basisSha512);
  const pin = createHash("sha512").update(canonicalJson(scope)).digest("hex");
  if (approval && approval.hash !== pin) throw new Error("The supplied approval does not match this exact pitch plan. Preview again.");
  if (approval && !io.writeNewFile) throw new Error("This host cannot write a new model without replacing an existing file.");
  const pitch = { type: "set_slope", segmentId, inPerFt: scope.inPerFt, flow: scope.flow, keep };
  const set = { type: "set_element_values", elementIds: [segmentId], values: { [START_INVERT_KEY]: scope.targetInverts[0], [END_INVERT_KEY]: scope.targetInverts[1] } };
  const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["run_segment", "mep_system"], levels: true }, parameters: {},
  run(ctx) {
    ctx.label("Pitch one open native pipe to the reviewed CAD elevations");
    ctx.edit(${JSON.stringify(pitch)});
    ctx.edit(${JSON.stringify(set)});
    const next = ctx.model.get(${JSON.stringify(segmentId)});
    const original = ${JSON.stringify({ start: seg.start, end: seg.end })};
    const zs = ${JSON.stringify(scope.targetZ)};
    if (next.kind !== "run_segment" || next.start.x !== original.start.x || next.start.y !== original.start.y ||
      next.end.x !== original.end.x || next.end.y !== original.end.y ||
      Math.abs(next.start.z - zs[0]) > 0.001000001 || Math.abs(next.end.z - zs[1]) > 0.001000001) {
      throw new Error("The native commands do not produce the exact reviewed endpoint elevations.");
    }
  },
});`;
  const run = await runScriptThroughCoreTools(model, source, { repoRoot: io.repoRoot, apply: approval !== null });
  if (!run.ok || run.preview?.status !== "previewed") throw new Error("The native pipe proposal was refused at " + run.stage + ": " +
    String(run.preview?.message ?? run.applied?.message ?? JSON.stringify(run.checked.findings ?? [])));
  if (!same(run.preview.changes, { creates: 0, edits: 1, deletes: 0 })) throw new Error("The preview would affect more than the selected native pipe.");
  if (approval) {
    const saved = run.model.elements[segmentId];
    const expectedValues = { ...seg.values, ...set.values };
    if (saved?.kind !== "run_segment" || !geometryMatch(saved, seg, scope.targetZ) || !same(saved.values, expectedValues) ||
      !same(unchangedPipeFields(saved), unchangedPipeFields(seg)) || run.model.modelId !== model.modelId || run.model.revision <= model.revision ||
      !same(run.model.connections, model.connections) || !same(run.model.settings, model.settings) ||
      !same(Object.entries(run.model.elements).filter(([id]) => id !== segmentId).sort(), Object.entries(model.elements).filter(([id]) => id !== segmentId).sort())) {
      throw new Error("The native save changed something outside the reviewed pipe geometry and inverts. No file was written.");
    }
    if (!await io.writeNewFile!(approval.destination, new TextEncoder().encode(modelFileText(run.model)))) throw new Error("Destination exists. No file was replaced.");
  }
  io.stdout(JSON.stringify({ status: approval ? "saved_new_model" : "previewed", scope, planSha512: pin, changes: run.preview.changes,
    ...(approval ? { destination: approval.destination, savedRevision: run.model.revision } : { nothing_changed: true }) }, null, 2));
  return 0;
}
