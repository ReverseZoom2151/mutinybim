import { commandIssueMessage, commandSchema, dist3, executeCommand, pipeDims, portInfo, runHeightMm, slopeInPerFt, withUpgradePolicy, type Command, type ModelState, type PortRef, type RunSegment } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { hasSliceFeature, onWorking, sliceOf } from "./working";

type End = "start" | "end";

export interface PipeGradePreviewSpec {
  readonly segmentId: string;
  readonly slope: Measure;
  readonly fallToward: End;
  readonly fixedEnd: End;
  /** Stage a normal edit preview for approval, instead of only reporting. */
  readonly stage?: boolean;
}

export interface PipeGradeFrame {
  readonly centreline: Readonly<Record<End, Measure>>;
  /** Model elevations, using the same bore inset as the native plumbing diagram. */
  readonly invert: Readonly<Record<End, Measure>> | null;
  /** Signed fall measured toward the requested downstream end. */
  readonly fall: Measure;
  readonly slope: Measure;
}

export type PipeGradePreview =
  | { readonly status: "not_checked" | "refused"; readonly reason: string; readonly elementIds?: readonly string[] }
  | {
      readonly status: "previewed" | "staged";
      readonly segmentId: string;
      readonly levelId: string;
      readonly fixedEnd: End;
      readonly fallToward: End;
      readonly invertSource: "listed_bore" | "unavailable";
      readonly before: PipeGradeFrame;
      readonly after: PipeGradeFrame;
      readonly changedIds: readonly string[];
    };

const length = (mm: number) => measure("length", mm, "mm");
const end = (which: unknown): which is End => which === "start" || which === "end";

function gradeFrame(model: ModelState, segment: RunSegment, direction: End, radius: number | null): PipeGradeFrame {
  const start = runHeightMm(model.elements, segment.levelId, segment.start.z);
  const finish = runHeightMm(model.elements, segment.levelId, segment.end.z);
  const fall = direction === "end" ? start - finish : finish - start;
  return {
    centreline: { start: length(start), end: length(finish) },
    invert: radius === null ? null : { start: length(start - radius), end: length(finish - radius) },
    fall: length(fall), slope: measure("slope", slopeInPerFt(segment) * Math.sign(fall), "in/ft"),
  };
}

/** Use the native slope command, not a second rule or route calculation. */
export function previewPipeGrade(ctx: ScriptContext, spec: PipeGradePreviewSpec): PipeGradePreview {
  if (!end(spec?.fallToward) || !end(spec.fixedEnd) || spec.slope?.kind !== "slope" || !Number.isFinite(spec.slope.value)) {
    return { status: "refused", reason: "Give a measured slope, the end it falls toward, and the end to hold fixed." };
  }
  const raw: Extract<Command, { type: "set_slope" }> = {
    type: "set_slope", segmentId: spec.segmentId, inPerFt: measureIn(spec.slope, "in/ft"),
    flow: spec.fallToward === "end" ? "toward_end" : "toward_start", keep: spec.fixedEnd === spec.fallToward ? "downstream" : "upstream",
  };
  const parsed = commandSchema.safeParse(raw);
  if (!parsed.success) return { status: "refused", reason: commandIssueMessage(parsed.error, raw) };
  const result = onWorking(ctx, "plumbing.previewPipeGrade", (model): PipeGradePreview => {
    const before = model.elements[spec.segmentId];
    if (!before) return { status: "not_checked", reason: "Read the selected pipe segment before previewing its grade." };
    if (before.kind !== "run_segment" || before.domain !== "pipe" || before.size.shape !== "pipe" || before.flex) {
      return { status: "refused", reason: "Choose one straight pipe segment." };
    }
    if (model.elements[before.levelId]?.kind !== "level" || model.elements[before.systemId]?.kind !== "mep_system") {
      return { status: "not_checked", reason: "Read the selected pipe's level and system so its elevation and native slope rule can be checked." };
    }
    if ((before.links.start || before.links.end || before.branches.length) && sliceOf(ctx)?.complete !== true) {
      return { status: "not_checked", reason: "A connected pipe needs a complete native read to show every geometry change." };
    }
    const trial = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(model, parsed.data));
    if (!trial.ok) return { status: "refused", reason: trial.error.message, elementIds: trial.error.elementIds };
    const after = trial.model.elements[before.id];
    const held = before[spec.fixedEnd];
    if (after?.kind !== "run_segment" || after.levelId !== before.levelId || after[spec.fixedEnd].x !== held.x || after[spec.fixedEnd].y !== held.y || after[spec.fixedEnd].z !== held.z ||
        trial.changedIds.length > 32 || trial.removedIds.length || trial.addedConnections.length || trial.removedConnections.length) {
      return { status: "not_checked", reason: "The native result couldn't be verified as a bounded change with the chosen end held fixed." };
    }
    const dims = pipeDims(before.size);
    const radius = dims.listed && Number.isFinite(dims.idMm) && dims.idMm > 0 ? dims.idMm / 2 : null;
    return {
      status: spec.stage ? "staged" : "previewed", segmentId: before.id, levelId: before.levelId,
      fixedEnd: spec.fixedEnd, fallToward: spec.fallToward, invertSource: radius === null ? "unavailable" : "listed_bore",
      before: gradeFrame(model, before, spec.fallToward, radius), after: gradeFrame(trial.model, after, spec.fallToward, radius), changedIds: [...trial.changedIds].sort(),
    };
  });
  if (result.status === "staged") ctx.edit(raw);
  return result;
}


export interface PipeGradeChainSpec {
  /** Exact straight pipe IDs in travel order, starting at the fixed point. */
  readonly segmentIds: readonly string[];
  readonly fixedEnd: End;
  readonly fall: "away_from_fixed" | "toward_fixed";
  readonly slope: Measure;
  /** Stage all checked native edits together for existing model approval. */
  readonly stage?: boolean;
}

export type PipeGradeChainEvidence =
  | { readonly status: "not_checked" | "refused"; readonly reason: string; readonly excludedIds: readonly string[] }
  | { readonly status: "previewed" | "staged"; readonly fixedInvert: Measure; readonly changedIds: readonly string[];
      readonly legs: readonly { readonly segmentId: string; readonly from: End; readonly before: PipeGradeFrame; readonly after: PipeGradeFrame }[] };

const stop = (status: "not_checked" | "refused", reason: string, excludedIds: readonly string[] = []): PipeGradeChainEvidence =>
  ({ status, reason, excludedIds });
const opposite = (which: End): End => which === "start" ? "end" : "start";
const linksTo = (ref: PortRef | undefined, elementId: string, port: string) => ref?.elementId === elementId && ref.port === port;
const samePoint = (a: RunSegment[End], b: RunSegment[End]) => a.x === b.x && a.y === b.y && a.z === b.z;
const gradeDiameter = (seg: RunSegment) => {
  if (seg.size.shape !== "pipe") return null;
  const dims = pipeDims(seg.size);
  return dims.listed && Number.isFinite(dims.idMm) && dims.idMm > 0 ? dims.idMm : null;
};

/** A reviewed linear chain, never automates a route search or changes the system criteria. */
export function previewPipeGradeChain(ctx: ScriptContext, spec: PipeGradeChainSpec): PipeGradeChainEvidence {
  if (sliceOf(ctx)?.complete !== true) return stop("not_checked", "Read the complete native model to check every connected change.");
  if (!Array.isArray(spec?.segmentIds) || spec.segmentIds.length < 2 || spec.segmentIds.length > 12 ||
      new Set(spec.segmentIds).size !== spec.segmentIds.length || !end(spec.fixedEnd) ||
      (spec.fall !== "away_from_fixed" && spec.fall !== "toward_fixed") || spec.slope?.kind !== "slope" ||
      !Number.isFinite(spec.slope.value) || spec.slope.value <= 0) {
    return stop("refused", "Choose two to twelve distinct pipe segments, a fixed end, fall direction, and a positive measured slope.");
  }
  const inPerFt = measureIn(spec.slope, "in/ft");
  const commands: Extract<Command, { type: "set_slope" }>[] = [];
  const evidence = onWorking(ctx, "plumbing.previewPipeGradeChain", (model): PipeGradeChainEvidence => {
    const allowed = new Set(spec.segmentIds);
    const fittingIds = new Set<string>();
    const legs: { seg: RunSegment; from: End; downstream: End; radius: number }[] = [];
    let from = spec.fixedEnd;
    let systemId = "";
    let levelId = "";
    let diameter = 0;
    for (const [i, id] of spec.segmentIds.entries()) {
      const row = model.elements[id];
      if (!row) return stop("not_checked", "A selected run was not read.", [id]);
      if (row.kind !== "run_segment" || row.domain !== "pipe" || row.flex || row.branches.length ||
          Math.hypot(row.start.x - row.end.x, row.start.y - row.end.y) < 1) {
        return stop("refused", "The grade chain needs straight, pitched-capable pipe legs without hosted items or branches.", [id]);
      }
      const dia = gradeDiameter(row);
      const level = model.elements[row.levelId];
      const system = model.elements[row.systemId];
      if (dia === null || level?.kind !== "level" || !Number.isFinite(level.elevationMm) || system?.kind !== "mep_system") {
        return stop("not_checked", "The pipe bore, level or system cannot be verified.", [id]);
      }
      if (i === 0) { systemId = row.systemId; levelId = row.levelId; diameter = dia; }
      if (row.systemId !== systemId || row.levelId !== levelId || dia !== diameter) {
        return stop("refused", "This grade chain needs one native system, level datum and known pipe bore.", [id]);
      }
      const out = opposite(from);
      legs.push({ seg: row, from, downstream: spec.fall === "away_from_fixed" ? out : from, radius: dia / 2 });
      const link = row.links[out];
      const next = spec.segmentIds[i + 1];
      if (!next) {
        if (link) return stop("refused", "The moving end is attached beyond the selected chain.", [id, link.elementId]);
        continue;
      }
      if (!link) return stop("refused", "The next selected leg is not joined to this one.", [id, next]);
      let entering = link;
      let back = { elementId: row.id, port: out as string };
      if (link.elementId !== next) {
        const elbow = model.elements[link.elementId];
        if (elbow?.kind !== "run_fitting" || elbow.fittingType !== "elbow" || elbow.host ||
            elbow.systemId !== systemId || elbow.levelId !== levelId || elbow.ports.length !== 2 || allowed.has(elbow.id)) {
          return stop("refused", "Only an explicit two-port native elbow may join successive selected legs.", [id, link.elementId, next]);
        }
        const inbound = elbow.ports.find(({ id: port }) => port === link.port);
        const outbound = elbow.ports.find(({ id: port }) => port !== link.port);
        if (!linksTo(inbound?.link, row.id, out) || !outbound?.link || outbound.link.elementId !== next) {
          return stop("refused", "The elbow does not join the selected legs on both sides.", [id, elbow.id, next]);
        }
        allowed.add(elbow.id);
        fittingIds.add(elbow.id);
        entering = outbound.link;
        back = { elementId: elbow.id, port: outbound.id };
      }
      const following = model.elements[next];
      if (!end(entering.port) || following?.kind !== "run_segment" || !linksTo(following.links[entering.port], back.elementId, back.port)) {
        return stop("refused", "Successive pipe legs must have reciprocal native links.", [id, next]);
      }
      from = entering.port;
    }

    let candidate = model;
    const changed = new Set<string>();
    for (const leg of legs) {
      const current = candidate.elements[leg.seg.id];
      if (current?.kind !== "run_segment") return stop("not_checked", "The native candidate lost a selected leg.", [leg.seg.id]);
      const move = opposite(leg.from);
      const plan = Math.hypot(current.start.x - current.end.x, current.start.y - current.end.y);
      const expectedZ = current[leg.from].z + (move === leg.downstream ? -1 : 1) * (inPerFt / 12) * plan;
      if (Math.abs(current[move].z - expectedZ) <= 0.00051) continue;
      const step: (typeof commands)[number] = { type: "set_slope", segmentId: leg.seg.id, inPerFt,
        flow: leg.downstream === "end" ? "toward_end" : "toward_start",
        keep: leg.from === leg.downstream ? "downstream" : "upstream" };
      const parsed = commandSchema.safeParse(step);
      if (!parsed.success) return stop("refused", commandIssueMessage(parsed.error, step), [leg.seg.id]);
      const native = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(candidate, parsed.data));
      if (!native.ok) return stop("refused", native.error.message, native.error.elementIds ?? [leg.seg.id]);
      const outside = native.changedIds.filter((id) => !allowed.has(id));
      if (outside.length || native.removedIds.length || native.addedConnections.length || native.removedConnections.length) {
        return stop("refused", "Regrading would affect records or connections outside the reviewed chain.", [...outside, ...native.removedIds]);
      }
      const moved = native.model.elements[leg.seg.id];
      if (moved?.kind !== "run_segment" || !samePoint(current[leg.from], moved[leg.from])) {
        return stop("refused", "The native grading step did not hold its entered end.", [leg.seg.id]);
      }
      for (const id of native.changedIds) changed.add(id);
      candidate = native.model;
      commands.push(step);
    }

    const frames: Extract<PipeGradeChainEvidence, { legs: unknown }>["legs"][number][] = [];
    for (const leg of legs) {
      const old = leg.seg;
      const after = candidate.elements[old.id];
      if (after?.kind !== "run_segment" || after.levelId !== old.levelId || after.systemId !== old.systemId ||
          gradeDiameter(after) !== leg.radius * 2 || JSON.stringify(after.links) !== JSON.stringify(old.links) ||
          after.start.x !== old.start.x || after.start.y !== old.start.y || after.end.x !== old.end.x || after.end.y !== old.end.y) {
        return stop("refused", "Regrading changed the selected pipe plan, bore, datum or links.", [old.id]);
      }
      for (const own of ["start", "end"] as const) {
        const link = after.links[own];
        if (!link || !allowed.has(link.elementId)) continue;
        const other = portInfo(candidate.elements, link);
        if (!other || !linksTo(other.link, after.id, own) ||
            dist3(after[own], other.position) > model.settings.connectorToleranceMm) {
          return stop("refused", "Two selected ports no longer meet at their native joint.", [after.id, link.elementId]);
        }
      }
      const plan = Math.hypot(after.start.x - after.end.x, after.start.y - after.end.y);
      const actualFall = after[opposite(leg.downstream)].z - after[leg.downstream].z;
      if (Math.abs(actualFall - (inPerFt / 12) * plan) > 0.00051) {
        return stop("refused", "A later native grading step moved an earlier leg off the reviewed grade.", [old.id]);
      }
      frames.push({ segmentId: old.id, from: leg.from, before: gradeFrame(model, old, leg.downstream, leg.radius),
        after: gradeFrame(candidate, after, leg.downstream, leg.radius) });
    }
    for (const id of fittingIds) {
      const a = model.elements[id], b = candidate.elements[id];
      if (a?.kind !== "run_fitting" || b?.kind !== "run_fitting" || b.fittingType !== a.fittingType ||
          b.levelId !== a.levelId || b.systemId !== a.systemId ||
          JSON.stringify(b.ports.map(({ id, link }) => [id, link])) !== JSON.stringify(a.ports.map(({ id, link }) => [id, link]))) {
        return stop("refused", "A junction's identity or links changed during regrading.", [id]);
      }
    }
    const first = frames[0]!;
    const invert = first.before.invert?.[spec.fixedEnd];
    if (!invert || invert.value !== first.after.invert?.[spec.fixedEnd]?.value) {
      return stop("refused", "The selected fixed invert did not remain exact.", [first.segmentId]);
    }
    return { status: spec.stage && commands.length ? "staged" : "previewed", fixedInvert: invert, changedIds: [...changed].sort(), legs: frames };
  });
  if (evidence.status === "staged") for (const command of commands) ctx.edit(command);
  return evidence;
}
