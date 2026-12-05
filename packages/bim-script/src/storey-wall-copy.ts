import { canonicalJson, commandIssueMessage, commandSchema, documentIndex, elementClass, elementLevel, elementsOfKind, executeCommand,
  withUpgradePolicy, type BimElement, type CreateCommand, type ModelState, type Opening, type Wall } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { jsonBytes } from "./output";
import { hasSliceFeature, onWorkingWithTouched, sliceOf } from "./working";

export interface StoreyWallCopyIdPair {
  readonly sourceId: string;
  readonly copyId: string;
}

export interface StoreyWallCopySpec {
  readonly sourceLevelId: string;
  readonly targetLevelId: string;
  readonly wall: StoreyWallCopyIdPair;
  readonly openings?: readonly StoreyWallCopyIdPair[];
  readonly expected?: { readonly modelId: string; readonly revision: number };
  /** Stage this exact selection for ordinary script approval. Default: read only. */
  readonly stage?: boolean;
}

export interface StoreyWallCopyOmission {
  readonly id: string;
  readonly kind: "unselected_opening" | "wall_mounted_part" | "drawing_tag" | "collection_group";
}

export type StoreyWallCopyReview =
  | { readonly status: "not_checked" | "refused"; readonly message: string }
  | {
      readonly status: "previewed" | "staged";
      readonly snapshot: { readonly modelId: string; readonly revision: number };
      readonly sourceLevelId: string;
      readonly targetLevelId: string;
      readonly wall: StoreyWallCopyIdPair & { readonly sharedTypeId: string | null; readonly baseAboveLevel: Measure; readonly markCleared: boolean };
      readonly openings: readonly (StoreyWallCopyIdPair & { readonly fromHostId: string; readonly toHostId: string;
        readonly sharedTypeId: string | null; readonly station: Measure; readonly markCleared: boolean })[];
      readonly omitted: { readonly total: number; readonly shown: readonly StoreyWallCopyOmission[] };
    };

type CreateWall = Extract<CreateCommand, { type: "create_element" }>;
type CreateOpening = Extract<CreateCommand, { type: "create_hosted" }>;
const MAX_OPENINGS = 8;
const idOrder = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const own = (model: ModelState, id: string): BimElement | undefined => Object.getOwnPropertyDescriptor(model.elements, id)?.value as BimElement | undefined;
const phased = (el: Wall | Opening) => el.phaseCreated !== undefined || el.phaseDemolished !== undefined || el.constructionStageId !== undefined;
const fixedLine = (el: Wall) => el.placement?.kind === "line" && !el.bodyProfile && el.placement.startOffsetMm === el.placement.endOffsetMm &&
  el.placement.topLevelId === undefined && el.placement.topOffsetMm === undefined && !el.placement.topSurface && !el.placement.baseSurface &&
  el.placement.lateral === "center" && el.placement.vertical === "bottom" && !el.placement.rollDeg ? el.placement : null;

/** Detect a coincident axis on the target level, not proximity or clash clearance. */
function overlapsAxis(source: Wall, other: Wall): boolean {
  const dx = source.end.x - source.start.x, dy = source.end.y - source.start.y;
  const len = Math.hypot(dx, dy), tolerance = 0.1;
  if (len <= tolerance) return false;
  const along = (p: Wall["start"]) => ((p.x - source.start.x) * dx + (p.y - source.start.y) * dy) / len;
  const across = (p: Wall["start"]) => Math.abs(((p.x - source.start.x) * dy - (p.y - source.start.y) * dx) / len);
  if (across(other.start) > tolerance || across(other.end) > tolerance) return false;
  const a = along(other.start), b = along(other.end);
  return Math.min(len, Math.max(a, b)) - Math.max(0, Math.min(a, b)) > tolerance;
}

function omitted(model: ModelState, wall: Wall, openings: readonly Opening[]) {
  const known = new Map<string, StoreyWallCopyOmission>();
  const add = (kind: StoreyWallCopyOmission["kind"], id: string) => known.set(`${kind}:${id}`, { kind, id });
  const selected = new Set<string>(openings.map((opening) => opening.id));
  for (const el of elementsOfKind(model.elements, "opening")) {
    if (el.hostId === wall.id && !selected.has(el.id)) add("unselected_opening", el.id);
  }
  for (const el of elementsOfKind(model.elements, "part")) {
    if (el.host && "elementId" in el.host && el.host.elementId === wall.id) add("wall_mounted_part", el.id);
  }
  const docs = documentIndex(model);
  for (const el of [wall, ...openings]) {
    if (el.groupId) add("collection_group", el.groupId);
    for (const tag of docs.tagsByElement.get(el.id) ?? []) add("drawing_tag", tag.id);
  }
  const rows = [...known.values()].sort((a, b) => idOrder(a.kind, b.kind) || idOrder(a.id, b.id));
  const shown: StoreyWallCopyOmission[] = [];
  let bytes = 2;
  for (const row of rows) {
    const cost = jsonBytes(row) + 1;
    if (shown.length === 16 || bytes + cost > 1500) break;
    shown.push(row);
    bytes += cost;
  }
  return { total: rows.length, shown };
}

function review(model: ModelState, spec: StoreyWallCopySpec, serverReads: (feature: string) => boolean):
  { readonly report: StoreyWallCopyReview; readonly commands?: readonly CreateCommand[] } {
  const fail = (message: string, status: "not_checked" | "refused" = "refused") => ({ report: { status, message } });
  if (spec.expected && (model.modelId !== spec.expected.modelId || model.revision !== spec.expected.revision)) {
    return fail("The saved model or revision changed. Select the wall and openings again.", "not_checked");
  }
  if (!spec.wall || (spec.openings !== undefined && (!Array.isArray(spec.openings) || spec.openings.length > MAX_OPENINGS))) {
    return fail(`Choose one wall and up to ${MAX_OPENINGS} openings with their exact source and copy IDs.`);
  }
  const openingPairs = spec.openings ?? [];
  const pairs = [spec.wall, ...openingPairs];
  const exactId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 160 && id.trim() === id;
  if (!exactId(spec.sourceLevelId) || !exactId(spec.targetLevelId) || pairs.some((p) => !p || !exactId(p.sourceId) || !exactId(p.copyId)) ||
      new Set(pairs.map((p) => p.sourceId)).size !== pairs.length || new Set(pairs.map((p) => p.copyId)).size !== pairs.length) {
    return fail("Use distinct, exact source and copy IDs and two exact level IDs.");
  }
  const sourceLevel = own(model, spec.sourceLevelId), targetLevel = own(model, spec.targetLevelId);
  if (sourceLevel?.kind !== "level" || targetLevel?.kind !== "level" || sourceLevel.id === targetLevel.id) {
    return fail("Choose different existing source and destination levels.");
  }
  if (pairs.some((p) => own(model, p.copyId))) return fail("A proposed copy ID already exists. Supply unused IDs.");
  const wall = own(model, spec.wall.sourceId);
  const line = wall?.kind === "wall" ? fixedLine(wall) : null;
  if (wall?.kind !== "wall" || !line || line.levelId !== sourceLevel.id || phased(wall) || wall.provenance?.linkedCopy || elementClass(model.elements, wall) !== "arch.wall") {
    return fail("Select a native straight, fixed-height wall on the source level with no phase, construction stage, or linked source.");
  }
  if (elementsOfKind(model.elements, "wall").some((w) => elementLevel(model.elements, w)?.id === targetLevel.id && overlapsAxis(wall, w))) {
    return fail("A wall already occupies part of this line on the destination level. Review that wall before copying.");
  }
  const openings: Opening[] = [];
  for (const pair of openingPairs) {
    const el = own(model, pair.sourceId);
    if (el?.kind !== "opening" || el.hostId !== wall.id || (el.openingType !== "door" && el.openingType !== "window") ||
        phased(el) || el.provenance?.linkedCopy || elementClass(model.elements, el) !== `arch.${el.openingType}`) {
      return fail("Every selected opening must be a native, unphased door or window on the exact selected wall.");
    }
    openings.push(el);
  }
  const { mark, ...wallValues } = wall.values ?? {};
  const createWall: CreateWall = { type: "create_element", kind: "wall", elementId: spec.wall.copyId, levelId: targetLevel.id,
    placement: { kind: "line", start: wall.start, end: wall.end }, size: { thicknessMm: wall.thickness, heightMm: wall.height },
    baseOffsetMm: line.startOffsetMm, ...(wall.typeId ? { typeId: wall.typeId } : {}), ...(Object.keys(wallValues).length ? { values: wallValues } : {}) };
  const createOpenings = openings.map((el, i): CreateOpening => ({ type: "create_hosted", kind: "opening",
    elementId: openingPairs[i]!.copyId, hostId: spec.wall.copyId, s: el.offset, side: el.values?.["host.side"] === -1 ? -1 : 1,
    openingType: el.openingType, size: { widthMm: el.width, heightMm: el.height }, ...(el.typeId ? { typeId: el.typeId } : {}),
    ...(el.values ? { values: el.values } : {}) }));
  const commands = [createWall, ...createOpenings];
  const raw = { type: "batch_edits", commands };
  const parsed = commandSchema.safeParse(raw);
  if (!parsed.success) return fail(commandIssueMessage(parsed.error, raw).slice(0, 400));
  const checked = withUpgradePolicy(serverReads, () => executeCommand(model, parsed.data));
  if (!checked.ok) return fail(checked.error.message.slice(0, 400));
  const targetIds = new Set(pairs.map((p) => p.copyId));
  if (checked.changedIds.length !== targetIds.size || checked.changedIds.some((id) => !targetIds.has(id)) || checked.removedIds.length ||
      checked.addedConnections.length || checked.removedConnections.length) return fail("Copying this selection would affect other model elements. Review it separately.");
  const copy = own(checked.model, spec.wall.copyId), copyLine = copy?.kind === "wall" ? fixedLine(copy) : null;
  if (copy?.kind !== "wall" || copyLine?.levelId !== targetLevel.id || copyLine.startOffsetMm !== line.startOffsetMm ||
      copy.height !== wall.height || copy.thickness !== wall.thickness || canonicalJson([copy.start, copy.end, copy.typeId, copy.values ?? {}]) !==
        canonicalJson([wall.start, wall.end, wall.typeId, wallValues])) return fail("The copied wall's geometry or stored type and values did not match.");
  const done: Extract<StoreyWallCopyReview, { status: "previewed" | "staged" }>["openings"][number][] = [];
  for (const [i, el] of openings.entries()) {
    const pair = openingPairs[i]!;
    const copied = own(checked.model, pair.copyId);
    if (copied?.kind !== "opening" || copied.hostId !== copy.id || copied.openingType !== el.openingType || copied.mark !== "" ||
        canonicalJson([copied.offset, copied.width, copied.height, copied.typeId, copied.values ?? {}]) !==
        canonicalJson([el.offset, el.width, el.height, el.typeId, el.values ?? {}])) return fail("The copied opening's host, size, station or stored values did not match.");
    done.push({ sourceId: el.id, copyId: copied.id, fromHostId: wall.id, toHostId: copy.id, sharedTypeId: copied.typeId ?? null,
      station: measure("length", copied.offset, "mm"), markCleared: el.mark !== "" });
  }
  return { commands, report: {
    status: spec.stage ? "staged" : "previewed", snapshot: { modelId: model.modelId, revision: model.revision },
    sourceLevelId: sourceLevel.id, targetLevelId: targetLevel.id,
    wall: { sourceId: wall.id, copyId: copy.id, sharedTypeId: copy.typeId ?? null, baseAboveLevel: measure("length", copyLine.startOffsetMm, "mm"), markCleared: typeof mark === "string" && mark !== "" },
    openings: done, omitted: omitted(model, wall, openings),
  } };
}

/** Stage exact wall and opening copies only after rehearsal on a complete saved model. */
export function storeyWallCopy(ctx: ScriptContext, spec: StoreyWallCopySpec): StoreyWallCopyReview {
  if (sliceOf(ctx)?.complete !== true) return { status: "not_checked", message: "Read the complete saved model before copying. Unread records can occupy or refer to the selected wall." };
  const result = onWorkingWithTouched(ctx, "building.storeyWallCopy", (model, touched): ReturnType<typeof review> => touched.length
    ? { report: { status: "not_checked", message: "Review the saved selection before proposing other edits in the script." } } as const
    : review(model, spec, (feature) => hasSliceFeature(ctx, feature)));
  if (result.report.status === "staged") for (const command of result.commands ?? []) ctx.edit(command);
  return result.report;
}
