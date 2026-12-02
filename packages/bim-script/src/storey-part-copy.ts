import { commandIssueMessage, commandSchema, executeCommand, withUpgradePolicy, type Command, type PartInstance } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { jsonBytes, MAX_SCRIPT_REPORT_BYTES } from "./output";
import { hasSliceFeature, onWorking, sliceOf } from "./working";

export interface StoreyPartCopySpec {
  readonly sourceLevelId: string;
  readonly targetLevelId: string;
  readonly pairs: readonly { readonly sourceId: string; readonly copyId: string }[];
  /** Stage copies in the script preview. The usual approval still applies the edit. Default: read only. */
  readonly stage?: boolean;
}

export interface StoreyCopyReference {
  readonly id: string;
  readonly kind: "connector_neighbor" | "service_link" | "group";
}

export interface StoreyCopyRow {
  readonly sourceId: string;
  readonly copyId: string;
  readonly sharedTypeId: string;
  readonly position: { readonly x: Measure; readonly y: Measure };
  readonly heightAboveLevel: Measure;
  readonly markCleared: boolean;
  readonly omittedReferenceCount: number;
  /** Sample of the known references that will not be reconnected or copied. */
  readonly omittedReferences: readonly StoreyCopyReference[];
}

export type StoreyPartCopyReport =
  | { readonly status: "not_checked" | "refused"; readonly reason: string; readonly elementIds?: readonly string[] }
  | {
      readonly status: "previewed" | "staged";
      readonly sourceLevelId: string;
      readonly targetLevelId: string;
      readonly scope: "supplied_native_parts_only";
      readonly readCoverage: "complete_native_model" | "script_slice_only";
      readonly copies: readonly StoreyCopyRow[];
    };

const MAX_PAIRS = 16;
const DETAILS_PER_PART = 8;
const MAX_BYTES = MAX_SCRIPT_REPORT_BYTES - 1024;
type CopyCommand = Extract<Command, { type: "copy_elements" }>;

function knownOmissions(src: PartInstance): StoreyCopyReference[] {
  const refs = new Map<string, StoreyCopyReference>();
  const add = (kind: StoreyCopyReference["kind"], id: string) => refs.set(JSON.stringify([kind, id]), { kind, id });
  for (const link of Object.values(src.links ?? {})) add("connector_neighbor", link.elementId);
  for (const linkId of [...Object.values(src.served ?? {}), ...(src.feeds ?? [])]) add("service_link", linkId);
  if (src.groupId) add("group", src.groupId);
  return [...refs.values()].sort((a, b) => a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Rehearse the same authority command that stage mode sends. Only copies, never the originals, are edited. */
export function storeyPartCopy(ctx: ScriptContext, spec: StoreyPartCopySpec): StoreyPartCopyReport {
  if (!Array.isArray(spec.pairs) || spec.pairs.length < 1 || spec.pairs.length > MAX_PAIRS) {
    return { status: "refused", reason: `Supply 1 to ${MAX_PAIRS} exact source/copy ID pairs at a time.` };
  }
  const raw: CopyCommand = {
    type: "copy_elements", ids: spec.pairs.map((pair) => pair.sourceId), newIds: spec.pairs.map((pair) => pair.copyId), delta: { x: 0, y: 0 },
    storey: { sourceLevelId: spec.sourceLevelId, targetLevelId: spec.targetLevelId },
  };
  const report = onWorking(ctx, "building.storeyPartCopy", (model): StoreyPartCopyReport => {
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) return { status: "refused", reason: commandIssueMessage(parsed.error, raw) };
    const complete = sliceOf(ctx)?.complete === true;
    const needed = new Set([spec.sourceLevelId, spec.targetLevelId, ...raw.ids]);
    for (const id of raw.ids) {
      const part = model.elements[id];
      if (part?.kind === "part") needed.add(part.typeId);
    }
    const unread = [...needed].filter((id) => !model.elements[id]);
    if (!complete && unread.length > 0) {
      return { status: "not_checked", reason: "Read the source and destination levels, the selected parts, and their types first.", elementIds: unread };
    }
    const applied = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(model, parsed.data));
    if (!applied.ok) return { status: "refused", reason: applied.error.message, elementIds: applied.error.elementIds };
    const rows: Array<{ readonly row: StoreyCopyRow; readonly refs: StoreyCopyReference[]; readonly sample: StoreyCopyReference[] }> = [];
    for (const pair of spec.pairs) {
      const src = model.elements[pair.sourceId], copy = applied.model.elements[pair.copyId];
      if (src?.kind !== "part" || copy?.kind !== "part" || copy.levelId !== spec.targetLevelId) {
        return { status: "refused", reason: "The copy could not be verified on the destination level." };
      }
      const refs = knownOmissions(src), sample: StoreyCopyReference[] = [];
      rows.push({
        refs, sample,
        row: {
          sourceId: src.id, copyId: copy.id, sharedTypeId: copy.typeId, heightAboveLevel: measure("length", copy.offsetMm, "mm"),
          position: { x: measure("length", copy.position.x, "mm"), y: measure("length", copy.position.y, "mm") },
          markCleared: src.mark !== "" && copy.mark === "",
          omittedReferenceCount: refs.length, omittedReferences: sample,
        },
      });
    }
    const preview: StoreyPartCopyReport = {
      status: spec.stage ? "staged" : "previewed",
      sourceLevelId: spec.sourceLevelId, targetLevelId: spec.targetLevelId, scope: "supplied_native_parts_only",
      readCoverage: complete ? "complete_native_model" : "script_slice_only", copies: rows.map(({ row }) => row),
    };
    let bytes = jsonBytes(preview);
    if (bytes > MAX_BYTES) return { status: "refused", reason: "The mapping is too large for one script report. Copy fewer parts at a time." };
    for (const { refs, sample } of rows) {
      for (const ref of refs) {
        if (sample.length >= DETAILS_PER_PART) break;
        const rowBytes = jsonBytes(ref) + (sample.length ? 1 : 0);
        if (bytes + rowBytes > MAX_BYTES) continue;
        sample.push(ref);
        bytes += rowBytes;
      }
    }
    return preview;
  });
  if (report.status === "staged") ctx.edit(raw);
  return report;
}
