// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalJson, END_INVERT_KEY, OUTER_DIAMETER_KEY, pipeDims, START_INVERT_KEY, VERTICAL_OFFSET_KEY, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import { CIVIL_STORM_SERVICE, GRADING_SURFACE_KIND, gradingSurfaceQuery, UTILITY_SERVICE, type cadUtilityReviewBasis, type CadUtilityRevision } from "@permitzip/bim-pack-civil";
import { assertSiteDrainMinimum } from "./cad-utility-edit";
import type { MutinyIo } from "./cli";
import { modelFileText } from "./model-file";

type Basis = ReturnType<typeof cadUtilityReviewBasis.parse>;
type Point = readonly [number, number, number];
type End = "start" | "end";
type JunctionSelection = { readonly newEnd: string; readonly segmentId: string; readonly existingEnd: string };
type AdditionPlan = ReturnType<typeof additionPlan>;
const same = (l: unknown, r: unknown) => canonicalJson(l) === canonicalJson(r);
const round = (n: number) => Math.round(n * 1000) / 1000;
const toleranceMm = 0.001000001;
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const close = (a: Point, b: Point) => distance(a, b) <= toleranceMm;
function overlaps(a: Point, b: Point, start: Point, end: Point, vectorToleranceMm: number): boolean {
  const length = distance(start, end);
  const direction = [(end[0] - start[0]) / length, (end[1] - start[1]) / length, (end[2] - start[2]) / length] as const;
  const station = (p: Point) => (p[0] - start[0]) * direction[0] + (p[1] - start[1]) * direction[1] + (p[2] - start[2]) * direction[2];
  const onLine = (p: Point, s: number) => distance(p, [start[0] + direction[0] * s, start[1] + direction[1] * s, start[2] + direction[2] * s]) <= vectorToleranceMm;
  const sa = station(a);
  const sb = station(b);
  return onLine(a, sa) && onLine(b, sb) && Math.min(length, Math.max(sa, sb)) - Math.max(0, Math.min(sa, sb)) > vectorToleranceMm;
}
const get = (model: ModelState, id: string) => Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;

function additionPlan(model: ModelState, basis: Basis, prior: CadUtilityRevision, revised: CadUtilityRevision, templateId: string,
  prefix: string, layer: string, zReference: string, basisSha512: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/.test(prefix)) throw new Error("Choose a new pipe prefix of up to 60 letters, digits, dots, underscores or hyphens.");
  const newId = prefix + "-s1";
  if (get(model, newId)) throw new Error("The new native pipe ID is already in the model.");
  if (!layer || layer.length > 200 || basis.bindings.some((binding) => binding.layer === layer)) throw new Error("Choose a dedicated new layer not bound to an existing pipe.");
  if (zReference !== "centerline" && zReference !== "invert" && zReference !== "crown") throw new Error("Choose invert, centerline or crown for CAD elevations.");
  if (prior.flattenedLayers.has(layer) || prior.lines.has(layer)) throw new Error("The selected layer already has prior geometry. Use revision review instead.");
  const candidates = revised.lines.get(layer);
  if (revised.flattenedLayers.has(layer) || !candidates || candidates.length !== 1) throw new Error("The new layer must contain exactly one 3D vector, without split or 2D geometry.");
  const template = get(model, templateId);
  if (template?.kind !== "run_segment" || template.domain !== "pipe" || template.size.shape !== "pipe") throw new Error("Choose an existing native pipe for the system, size and level.");
  const system = get(model, template.systemId);
  const level = get(model, template.levelId);
  if (level?.kind !== "level" || system?.kind !== "mep_system" ||
    ![UTILITY_SERVICE.water, UTILITY_SERVICE.sanitary, CIVIL_STORM_SERVICE].includes(system.systemKind ?? "")) {
    throw new Error("Choose a template on a native water, sanitary or storm system and a saved level.");
  }
  const override = template.values?.[OUTER_DIAMETER_KEY];
  const dimensions = pipeDims(template.size);
  const outerDiameterMm = Object.hasOwn(template.values ?? {}, OUTER_DIAMETER_KEY) ? override : dimensions.listed ? dimensions.odMm : null;
  if (typeof outerDiameterMm !== "number" || !Number.isFinite(outerDiameterMm) || outerDiameterMm <= 0) throw new Error("The template outside diameter is not known.");
  const surface = get(model, basis.surfaceId);
  const terrain = surface && String(surface.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(surface) : null;
  if (!surface || !terrain) throw new Error("The selected native grading surface cannot be read.");
  const scale = { mm: 1, cm: 10, m: 1000 }[basis.unit];
  // The CAD reader rounds each axis to 0.001 source units.
  const sourceVectorStepMm = scale / 1000;
  const vectorToleranceMm = Math.max(toleranceMm, Math.sqrt(3) * sourceVectorStepMm);
  const toInvert = ([x, y, z]: Point): Point => [
    round(x * scale + basis.offsetMm[0]), round(y * scale + basis.offsetMm[1]),
    round(z * scale + basis.offsetMm[2] - (zReference === "crown" ? outerDiameterMm : zReference === "centerline" ? outerDiameterMm / 2 : 0)),
  ];
  const [a, b] = candidates[0]!;
  const start = toInvert(a);
  const end = toInvert(b);
  const span = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (!Number.isFinite(span) || span <= 0) throw new Error("The new vector needs a finite horizontal span.");
  const inPerFt = Math.abs(end[2] - start[2]) / span * 12;
  const minimumInPerFt = assertSiteDrainMinimum(system, template.size.nominalMm, inPerFt);
  const cover = [start, end].map(([x, y, z]) => {
    const grade = terrain.elevationAt(x, y);
    if (typeof grade !== "number" || !Number.isFinite(grade)) throw new Error("Both new pipe endpoints need cover evidence on the selected grading surface.");
    return grade - z - outerDiameterMm;
  });
  const absoluteCenterline = ([x, y, z]: Point): Point => [x, y, round(z + outerDiameterMm / 2)];
  const absoluteStart = absoluteCenterline(start);
  const absoluteEnd = absoluteCenterline(end);
  const absolutePoint = (existing: RunSegment, p: RunSegment["start"]): Point => {
    const el = get(model, existing.levelId);
    const v = existing.values?.[VERTICAL_OFFSET_KEY] ?? 0;
    return [p.x, p.y, el?.kind === "level" && typeof v === "number" ? p.z + el.elevationMm + v : NaN];
  };
  const nearbySavedEndpoints: { selectedEnd: "start" | "end"; elementId: string; savedEnd: "start" | "end" }[] = [];
  let nearbySavedEndpointCount = 0;
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "run_segment" || el.domain !== "pipe") continue;
    const es = absolutePoint(el, el.start);
    const ee = absolutePoint(el, el.end);
    if (overlaps(es, ee, absoluteStart, absoluteEnd, vectorToleranceMm)) throw new Error("The surveyed vector duplicates or overlaps a saved native pipe. Use revision review instead.");
    for (const [savedEnd, p] of [["start", es], ["end", ee]] as const) {
      for (const [selectedEnd, q] of [["start", absoluteStart], ["end", absoluteEnd]] as const) {
        if (distance(p, q) <= model.settings.connectorToleranceMm) {
          nearbySavedEndpointCount += 1;
          if (nearbySavedEndpoints.length < 60) nearbySavedEndpoints.push({ selectedEnd, elementId: el.id, savedEnd });
        }
      }
    }
  }
  const startZ = round(absoluteStart[2] - level.elevationMm);
  const endZ = round(absoluteEnd[2] - level.elevationMm);
  const scope = {
    schema: "civil.cad-utility-addition-plan/v1", modelId: model.modelId, revision: model.revision, nativeSha512: basis.nativeSha512,
    baselineSha512: basis.baselineSha512, revisedSha512: basis.revisedSha512, basisSha512, templateId, templateVersion: template.version,
    layer, zReference, newId, levelId: level.id, systemId: system.id, serviceKind: system.systemKind, pipeSize: template.size, outerDiameterMm,
    surfaceId: surface.id, surfaceVersion: surface.version, startAtInvertMm: start, endAtInvertMm: end, endpointCoverMm: cover,
    inPerFt, minimumInPerFt, targetStart: [start[0], start[1], startZ] as const, targetEnd: [end[0], end[1], endZ] as const,
    sourceVectorStepMm, nearbySavedEndpointCount, nearbySavedEndpoints, sourceConnections: "not_established",
  };
  return scope;
}

function outerDiameter(pipe: RunSegment): number | undefined {
  if (pipe.size.shape !== "pipe") return undefined;
  const stored = pipe.values?.[OUTER_DIAMETER_KEY];
  if (Object.hasOwn(pipe.values ?? {}, OUTER_DIAMETER_KEY)) return typeof stored === "number" && Number.isFinite(stored) ? stored : undefined;
  const dims = pipeDims(pipe.size);
  return dims.listed ? dims.odMm : undefined;
}

function endWhich(value: string): End {
  if (value === "start" || value === "end") return value;
  throw new Error("Specify start or end for each named pipe endpoint.");
}

function explicitJunction(model: ModelState, plan: AdditionPlan, selection: JunctionSelection) {
  const newEnd = endWhich(selection.newEnd);
  const existingEnd = endWhich(selection.existingEnd);
  const existing = get(model, selection.segmentId);
  if (existing?.kind !== "run_segment" || existing.domain !== "pipe" || existing.flex || existing.systemId !== plan.systemId ||
    !same(existing.size, plan.pipeSize) || outerDiameter(existing) !== plan.outerDiameterMm) {
    throw new Error("Name a straight native pipe on the same saved system with the same pipe size, material and outside diameter.");
  }
  if (existing.links[existingEnd] || ("locked" in existing && existing.locked === true)) throw new Error("The named existing pipe endpoint needs to be unlocked and open.");
  const level = get(model, existing.levelId);
  const levelOfNew = get(model, plan.levelId);
  const offset = existing.values?.[VERTICAL_OFFSET_KEY] ?? 0;
  if (level?.kind !== "level" || levelOfNew?.kind !== "level" || typeof offset !== "number" || offset !== 0) {
    throw new Error("The junction requires an explicit level and no extra native endpoint offset.");
  }
  const p = existing[existingEnd];
  const target = newEnd === "start" ? plan.targetStart : plan.targetEnd;
  const gap = distance([p.x, p.y, p.z + level.elevationMm], [target[0], target[1], target[2] + levelOfNew.elevationMm]);
  if (!Number.isFinite(gap) || gap > toleranceMm) throw new Error("The named endpoints do not coincide. The junction will not snap or move either pipe.");
  const expectedInvert = newEnd === "start" ? plan.startAtInvertMm[2] : plan.endAtInvertMm[2];
  const key = existingEnd === "start" ? START_INVERT_KEY : END_INVERT_KEY;
  if (Object.hasOwn(existing.values ?? {}, key)) {
    const invert = existing.values?.[key];
    if (typeof invert !== "number" || !Number.isFinite(invert) || Math.abs(invert - expectedInvert) > toleranceMm) {
      throw new Error("The existing pipe's recorded invert disagrees with the surveyed endpoint. Resolve the discrepancy before connecting.");
    }
  }
  if (plan.serviceKind !== UTILITY_SERVICE.water) {
    const savedFall = existing.start.z - existing.end.z;
    const surveyedFall = plan.startAtInvertMm[2] - plan.endAtInvertMm[2];
    const nativeDownstream = savedFall > 0 ? "end" : "start";
    const surveyDownstream = surveyedFall > 0 ? "end" : "start";
    if (Math.abs(savedFall) <= toleranceMm || Math.abs(surveyedFall) <= toleranceMm ||
      (existingEnd === nativeDownstream) === (newEnd === surveyDownstream)) {
      throw new Error("The two gravity pipes need continuous fall through the named junction.");
    }
  }
  return { existing, facts: { newEnd, existingId: existing.id, existingVersion: existing.version, existingEnd, gapMm: gap,
    policy: "explicit_native_end_to_end" as const } };
}

function withoutEditedLink({ links: _links, version: _version, authoredRev: _authoredRev, ...rest }: RunSegment) { return rest; }

export async function runCadUtilityAddition(model: ModelState, basis: Basis, prior: CadUtilityRevision, revised: CadUtilityRevision,
  templateId: string, prefix: string, layer: string, zReference: string, basisSha512: string, io: MutinyIo,
  approval: { readonly hash: string; readonly destination: string } | null, connection: JunctionSelection | null = null): Promise<number> {
  const plan = additionPlan(model, basis, prior, revised, templateId, prefix, layer, zReference, basisSha512);
  const join = connection ? explicitJunction(model, plan, connection) : null;
  const scope = { ...plan, junction: join?.facts ?? null };
  const hash = createHash("sha512").update(canonicalJson(scope)).digest("hex");
  if (approval && approval.hash !== hash) throw new Error("The supplied approval does not match this exact addition plan. Preview again.");
  if (approval && !io.writeNewFile) throw new Error("This host cannot write a new model without replacing an existing file.");
  const [x, y, startZ] = scope.targetStart;
  const [ex, ey, endZ] = scope.targetEnd;
  const flow = startZ >= endZ ? "toward_end" : "toward_start";
  const values = { [START_INVERT_KEY]: scope.startAtInvertMm[2], [END_INVERT_KEY]: scope.endAtInvertMm[2], [OUTER_DIAMETER_KEY]: scope.outerDiameterMm };
  const sameGrade = startZ === endZ;
  const route = { type: "route_run", idPrefix: prefix, levelId: scope.levelId, domain: "pipe", size: scope.pipeSize,
    system: { id: scope.systemId, kind: scope.serviceKind }, elevationMm: startZ, points: [{ x, y }, { x: ex, y: ey }],
    slopeInPerFt: scope.inPerFt, flow: flow === "toward_end" ? "with_points" : "against_points" };
  const pitch = { type: "set_slope", segmentId: scope.newId, inPerFt: scope.inPerFt, flow,
    keep: flow === "toward_end" ? "upstream" : "downstream" };
  const a = join ? { elementId: scope.newId, port: join.facts.newEnd } : null;
  const b = join ? { elementId: join.facts.existingId, port: join.facts.existingEnd } : null;
  const connectStep = join ? "ctx.edit(" + JSON.stringify({ type: "connect_runs", a, b }) + ");" : "";
  const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["run_segment", "mep_system"], levels: true }, parameters: {},
  run(ctx) {
    ctx.label("Add one reviewed open CAD pipe");
    ctx.edit(${JSON.stringify(route)});
    const first = ctx.model.get(${JSON.stringify(scope.newId)});
    if (first.kind !== "run_segment") throw new Error("The native router did not create the requested straight pipe.");
    if (!${sameGrade} && Math.abs(first.end.z - ${endZ}) > 0.001000001) ctx.edit(${JSON.stringify(pitch)});
    ctx.edit(${JSON.stringify({ type: "set_element_values", elementIds: [scope.newId], values })});
    const p = ctx.model.get(${JSON.stringify(scope.newId)});
    if (p.kind !== "run_segment" || p.start.x !== ${x} || p.start.y !== ${y} || p.end.x !== ${ex} || p.end.y !== ${ey} ||
        Math.abs(p.start.z - ${startZ}) > 0.001000001 || Math.abs(p.end.z - ${endZ}) > 0.001000001 ||
        p.links.start || p.links.end || p.branches.length) throw new Error("The native pipe must have the exact reviewed endpoints before any explicit junction.");
    ${connectStep}
  },
});`;
  const run = await runScriptThroughCoreTools(model, source, { repoRoot: io.repoRoot, apply: approval !== null });
  if (!run.ok || run.preview?.status !== "previewed") throw new Error("The native pipe addition was refused at " + run.stage + ": " +
    String(run.preview?.message ?? run.applied?.message ?? JSON.stringify(run.checked.findings ?? [])));
  if (!same(run.preview.changes, { creates: 1, edits: join ? 1 : 0, deletes: 0 })) throw new Error("The router would change more than the requested pipe and explicit junction.");
  if (approval) {
    const saved = get(run.model, scope.newId);
    const allowed = new Set<string>([scope.newId, ...(join ? [join.existing.id] : [])]);
    const unrelated = (state: ModelState) => Object.entries(state.elements).filter(([id]) => !allowed.has(id)).sort();
    const expectedNewLinks = a && b ? { [a.port]: b } : {};
    if (join && a && b) {
      const connected = get(run.model, b.elementId);
      if (connected?.kind !== "run_segment" || !same(connected.links, { ...join.existing.links, [b.port]: a }) ||
        !same(withoutEditedLink(connected), withoutEditedLink(join.existing))) throw new Error("The exact existing endpoint did not link in place. No file was written.");
    }
    if (saved?.kind !== "run_segment" || saved.systemId !== scope.systemId || saved.levelId !== scope.levelId || !same(saved.size, scope.pipeSize) ||
      !same(saved.values, values) || !same(saved.links, expectedNewLinks) || saved.branches.length ||
      !close([saved.start.x, saved.start.y, saved.start.z], [x, y, startZ]) || !close([saved.end.x, saved.end.y, saved.end.z], [ex, ey, endZ]) ||
      run.model.modelId !== model.modelId || run.model.revision <= model.revision || !same(run.model.connections, model.connections) ||
      !same(run.model.settings, model.settings) || !same(unrelated(run.model), unrelated(model))) {
      throw new Error("Native save did not create only the specified pipe with the reviewed geometry and exact values. No file was written.");
    }
    if (!await io.writeNewFile!(approval.destination, new TextEncoder().encode(modelFileText(run.model)))) throw new Error("Destination exists. No file was replaced.");
  }
  io.stdout(JSON.stringify({ status: approval ? "saved_new_model" : "previewed", scope, planSha512: hash, changes: run.preview.changes,
    ...(approval ? { destination: approval.destination, savedRevision: run.model.revision } : { nothing_changed: true }) }, null, 2));
  return 0;
}
