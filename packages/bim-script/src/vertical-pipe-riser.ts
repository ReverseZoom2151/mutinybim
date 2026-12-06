import { executeCommand, floorForPiece, isBuildingStoryLevel, levelsByHeight, withUpgradePolicy, type Command, type FittingType, type PortRef, type RunPoint, type RunSize } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { onWorkingWithTouched, sliceOf } from "./working";

export interface VerticalPipeRiserSpec {
  /** Exact saved copy and revision being reviewed. */
  readonly modelId: string;
  readonly revision: number;
  /** Existing authored pipe system and distinct saved building story IDs. */
  readonly systemId: string;
  readonly lowerLevelId: string;
  readonly upperLevelId: string;
  /** World plan position. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Heights above the respective story datums. */
  readonly lowerHeight: Measure;
  readonly upperHeight: Measure;
  /** Explicit dimension and material. This helper never chooses a pipe size. */
  readonly size: Extract<RunSize, { readonly shape: "pipe" }>;
  /** A caller-chosen stable ID prefix for the proposed pieces. */
  readonly riserId: string;
  /** Requested takeoff stories to report. No branches are attached. At most eight. */
  readonly branchLevels?: readonly string[];
  /** Explicitly ask the native route to place its terminal cap, otherwise the end stays open. */
  readonly capEnd?: boolean;
  /** Absent: review only. True: put the checked operation in the normal script approval preview. */
  readonly stage?: boolean;
}

interface ReviewedRun {
  readonly id: string;
  readonly frameLevelId: string;
  readonly storyLevelId: string;
  readonly startMm: RunPoint;
  readonly endMm: RunPoint;
  readonly ports: readonly { readonly port: "start" | "end"; readonly linkedTo: PortRef | null }[];
}

interface ReviewedFitting {
  readonly id: string;
  readonly frameLevelId: string;
  readonly storyLevelId: string;
  readonly type: FittingType;
  readonly ports: readonly { readonly port: string; readonly positionMm: RunPoint; readonly linkedTo: PortRef | null }[];
}

function lengthMm(m: Measure): number {
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

/** Review a native disconnected route. Staging repeats the same checks at the pinned revision. */
export function reviewVerticalPipeRiser(ctx: ScriptContext, spec: VerticalPipeRiserSpec) {
  const slice = sliceOf(ctx);
  const refused = (reason: string) => ({ status: "refused" as const, reason });
  if (!slice?.reads.levels) return refused("Read the saved levels before reviewing a pipe riser.");
  const kinds = new Set(slice.reads.kinds ?? []);
  if (!slice.complete && !["mep_system", "run_segment", "run_fitting"].every((kind) => kinds.has(kind))) {
    return refused("Read the pipe system, runs and fittings before reviewing unused route IDs.");
  }
  return onWorkingWithTouched(ctx, "routes.reviewVerticalPipeRiser", (model, touched) => {
    if (touched.length) return refused("Review the pipe riser from a saved copy before making other edits.");
    if (model.modelId !== spec.modelId || model.revision !== spec.revision) {
      return refused("The selected model copy or revision changed. Read the intended stories and system again.");
    }
    const system = model.elements[spec.systemId];
    if (system?.kind !== "mep_system" || system.domain !== "pipe") return refused("Read the exact existing pipe system. The review never creates or guesses one.");
    const levels = levelsByHeight(model);
    const stories = levels.filter(isBuildingStoryLevel);
    const lower = stories.find((story) => story.id === spec.lowerLevelId);
    const upper = stories.find((story) => story.id === spec.upperLevelId);
    if (!lower || !upper || lower.elevationMm >= upper.elevationMm) return refused("Choose two saved building stories in ascending elevation.");
    const lowerHeight = lengthMm(spec.lowerHeight);
    const upperHeight = lengthMm(spec.upperHeight);
    const fromZ = lower.elevationMm + lowerHeight;
    const toZ = upper.elevationMm + upperHeight;
    if (lowerHeight < 0 || upperHeight < 0 || toZ <= fromZ) return refused("Choose nonnegative story offsets and an ascending riser span.");
    const crossed = stories.filter((story) => story.elevationMm >= lower.elevationMm && story.elevationMm <= toZ);
    const nativeCuts = levels.filter((level) => level.elevationMm > fromZ + 1 && level.elevationMm < toZ - 1);
    if (crossed.length > 8 || nativeCuts.length >= 8 || (spec.branchLevels?.length ?? 0) > 8) return refused("Review no more than eight stories or requested takeoffs at once.");
    if (crossed.some((story, i) => i > 0 && story.elevationMm - crossed[i - 1]!.elevationMm <= 1)) {
      return refused("Two saved stories are at effectively the same elevation. Resolve their identities before routing.");
    }
    if (crossed.some((story) => story.id !== lower.id && story.elevationMm <= fromZ) ||
        crossed.some((story) => story.elevationMm > upper.elevationMm)) {
      return refused("Choose offsets that stay within the named start and end stories.");
    }

    const at = { x: lengthMm(spec.at.x), y: lengthMm(spec.at.y) };
    const cmd: Extract<Command, { type: "route_run" }> = {
      type: "route_run", idPrefix: spec.riserId, levelId: lower.id, domain: "pipe", size: spec.size,
      system: { id: system.id, kind: system.systemKind, name: system.name }, riseStyle: "vertical", elevationMm: lowerHeight,
      points: [{ ...at, elevationMm: lowerHeight }, { ...at, elevationMm: toZ - lower.elevationMm }],
      ...(spec.capEnd ? { capEnd: true } : {}),
    };
    const features = new Set(slice.features);
    const result = withUpgradePolicy((feature) => features.has(feature), () => executeCommand(model, cmd));
    if (!result.ok) return refused(result.error.message);
    const preexisting = result.changedIds.filter((id) => model.elements[id] !== undefined);
    const joined = result.addedConnections.flatMap((c) => [c.a.elementId, c.b.elementId]).filter((id) => model.elements[id] !== undefined);
    if (result.removedIds.length || preexisting.length || joined.length) {
      const first = [...new Set([...result.removedIds, ...preexisting, ...joined])].slice(0, 4).join(", ");
      return refused(`The native preview would alter or join an existing object (${first}). Review that connection separately.`);
    }
    const runs: ReviewedRun[] = [];
    const fittings: ReviewedFitting[] = [];
    for (const id of result.changedIds) {
      const element = result.model.elements[id];
      if (element?.kind !== "run_segment" && element?.kind !== "run_fitting") return refused("The native preview would make a non-route record.");
      if (element.domain !== "pipe" || element.systemId !== system.id) return refused("The native preview did not keep the chosen pipe system.");
      const level = model.elements[element.levelId];
      if (level?.kind !== "level") return refused("The native preview contains a piece without a saved level.");
      const world = (p: { x: number; y: number; z: number }) => ({ x: p.x, y: p.y, z: p.z + level.elevationMm });
      if (element.kind === "run_segment") {
        const startMm = world(element.start), endMm = world(element.end);
        const story = floorForPiece(levels, level, (startMm.z + endMm.z) / 2);
        if (element.partition?.level !== story.name) return refused("The native preview did not preserve the checked story partition.");
        runs.push({ id, frameLevelId: level.id, storyLevelId: story.id, startMm, endMm,
          ports: (["start", "end"] as const).map((port) => ({ port, linkedTo: element.links[port] ?? null })) });
      } else {
        fittings.push({ id, frameLevelId: level.id, storyLevelId: floorForPiece(levels, level, world(element.position).z).id, type: element.fittingType,
          ports: element.ports.map((p) => ({ port: p.id, positionMm: world(p.position), linkedTo: p.link ?? null })) });
      }
    }
    runs.sort((a, b) => a.startMm.z - b.startMm.z || a.id.localeCompare(b.id));
    if (!runs.length || Math.abs(runs[0]!.startMm.z - fromZ) >= 0.001 ||
        Math.abs(runs.at(-1)!.endMm.z - toZ) >= 0.001 || runs.some((run, i) => i > 0 && Math.abs(run.startMm.z - runs[i - 1]!.endMm.z) >= 0.001) ||
        runs.some((run) => run.startMm.x !== at.x || run.endMm.x !== at.x || run.startMm.y !== at.y || run.endMm.y !== at.y)) {
      return refused("The native operation did not retain the requested plumb axis.");
    }
    const requestedBranches = [...new Set(spec.branchLevels ?? [])].map((levelId) => ({
      levelId,
      status: !stories.some((story) => story.id === levelId) ? "story_unread_or_missing" as const
        : !runs.some((run) => run.storyLevelId === levelId) ? "outside_route" as const
          : "unresolved_requires_explicit_branch" as const,
    }));
    if (spec.stage) ctx.edit(cmd);
    return {
      status: "checked" as const, staged: spec.stage === true, modelId: model.modelId, revision: model.revision,
      systemId: system.id, lowerLevelId: lower.id, upperLevelId: upper.id,
      checkedStories: crossed.map((story) => story.id), splitDatums: nativeCuts.map((level) => level.id), runs, fittings, requestedBranches,
    };
  });
}
