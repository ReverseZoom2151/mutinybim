import { commandIssueMessage, commandSchema, executeCommand, pipeDims, runHeightMm, slopeInPerFt, withUpgradePolicy, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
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
