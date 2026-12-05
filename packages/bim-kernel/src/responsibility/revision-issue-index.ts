// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { acceptDrawingReplacement, type DrawingReplacementDecision, type DrawingRevisionPin, type DrawingRevisionReview } from "../coordination/drawing-diff";
import { linkedDetailImpacts } from "../drawing/detail-staleness";
import { sheetViewports } from "../drawing/views";
import { elementsOfKind } from "../store";
import type { ModelState, Sheet } from "../types";

const line = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const id = line(240);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const pin = z.object({
  source: z.object({ key: id, revision: id, digest, format: z.enum(["dxf", "pdf"]).optional() }).strict(),
  receiptId: id, coordinateSetupId: id, frame: z.object({ modelId: id, levelId: id }).strict(),
}).strict();
const pair = z.object({ before: pin, after: pin }).strict();
export const revisionIssueArchiveBindingSchema = z.object({ reviewId: digest, primary: pair, companion: pair.optional() }).strict();
const kind = z.enum(["added", "removed", "moved", "geometry_changed", "layer_changed", "ambiguous"]);
const disposition = z.enum(["reissue", "no_sheet_change", "deferred"]);
const confirmation = z.object({ elementId: id, version: z.number().int().nonnegative() }).strict();
const impactVersion = z.object({ elementId: id, reviewedVersion: z.number().int().nonnegative(), currentVersion: z.number().int().nonnegative() }).strict();
export const drawingRevisionDispositionSchema = z.object({
  changeId: digest, state: disposition, reason: line(600), sheetIds: z.array(id).max(64).readonly(),
  confirmedImpacts: z.array(confirmation).max(256).readonly().optional(),
}).strict();
export type DrawingRevisionDisposition = z.infer<typeof drawingRevisionDispositionSchema>;

const linked = z.object({ sheetId: id, viewIds: z.array(id).min(1).max(64), elementIds: z.array(id).min(1).max(256) }).strict();
export const revisionIssueIndexSchema = z.object({
  schema: z.literal("drawing-revision-index/v1"),
  modelId: id, modelRevision: z.number().int().nonnegative(), snapshotDigest: digest, reviewId: digest,
  primary: pair, companion: pair.optional(),
  changes: z.array(z.object({ changeId: digest, kind, disposition: z.enum(["reissue", "no_sheet_change"]),
    publicReason: line(600), sheetIds: z.array(id).max(64), linkedSheets: z.array(linked).max(64),
    impacts: z.array(impactVersion).max(256) }).strict()).min(1).max(200),
  sheets: z.array(z.object({ id, number: id, title: id, changeIds: z.array(digest).min(1).max(200) }).strict()).min(1).max(256),
  coverage: z.literal("authored_view_links_and_explicit_review"),
}).strict();
export type RevisionIssueIndex = z.infer<typeof revisionIssueIndexSchema>;
export const REVISION_ISSUE_INDEX_FILE = "revision-index.json";
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const matches = (a: object, b: object) => hash(a) === hash(b);

function liveSheet(model: ModelState, id: string): Sheet {
  const sheet = model.elements[id];
  if (!sheet || sheet.kind !== "sheet" || sheet.deleted) throw new Error(`Sheet ${id} is not live in this model.`);
  return sheet;
}

/** Match actual authored dependencies, not all geometry that might be visible somewhere on a sheet. */
export function drawingRevisionSheetLinks(model: ModelState, review: DrawingRevisionReview) {
  if (review.after.frame.modelId !== model.modelId || model.elements[review.after.frame.levelId]?.kind !== "level") {
    throw new Error("The accepted drawing frame does not match the issue model and level.");
  }
  if (review.changes.length < 1 || review.changes.length > 200) throw new Error("Review from 1 through 200 classified source changes in one issue.");
  const sheetsByView = new Map<string, string[]>();
  const viewports = elementsOfKind(model.elements, "sheet").filter((row) => !row.deleted);
  for (const sheet of viewports) for (const { view } of sheetViewports(model, sheet)) {
    const sheets = sheetsByView.get(view.id) ?? [];
    if (!sheets.includes(sheet.id)) sheets.push(sheet.id);
    sheetsByView.set(view.id, sheets);
  }
  return review.changes.map((change) => {
    const impactVersions = change.impacts.map(({ ref }) => {
      const current = model.elements[ref.elementId];
      if (!current || ("deleted" in current && current.deleted === true)) {
        throw new Error(`An impacted record (${ref.elementId}) is no longer live. Reconcile this drawing review before preparing the issue.`);
      }
      return { elementId: ref.elementId, reviewedVersion: ref.elementVersion, currentVersion: current.version };
    }).sort((a, b) => compare(a.elementId, b.elementId));
    const impacts = linkedDetailImpacts(model, change.impacts.map(({ ref }) => ref.elementId), { includeAllViewTypes: true });
    const bySheet = new Map<string, { viewIds: Set<string>; elementIds: Set<string> }>();
    for (const view of impacts) for (const sheetId of sheetsByView.get(view.viewId) ?? []) {
      const row = bySheet.get(sheetId) ?? { viewIds: new Set<string>(), elementIds: new Set<string>() };
      row.viewIds.add(view.viewId);
      for (const elementId of view.matchedElementIds) row.elementIds.add(elementId);
      bySheet.set(sheetId, row);
    }
    return { changeId: change.id, kind: change.kind, impacts: impactVersions, linkedSheets: [...bySheet.entries()].sort(([a], [b]) => compare(a, b))
      .map(([sheetId, row]) => ({ sheetId, viewIds: [...row.viewIds].sort(compare), elementIds: [...row.elementIds].sort(compare) })) };
  });
}

/** Build the exact changed sheet selection. The host checks originals and later authorizes the frozen handoff. */
export function buildRevisionIssueIndex(model: ModelState, applied: { readonly review: DrawingRevisionReview; readonly decision: DrawingReplacementDecision },
  supplied: unknown, companion?: { readonly before: DrawingRevisionPin; readonly after: DrawingRevisionPin }): RevisionIssueIndex {
  const { review, decision } = applied;
  acceptDrawingReplacement({ current: review.before, history: [] }, review, decision); // validates the accepted review id and exact contents
  const states = z.array(drawingRevisionDispositionSchema).min(1).max(200).parse(supplied);
  if (states.length !== review.changes.length || !unique(states.map((row) => row.changeId))) throw new Error("Record one explicit disposition for every drawing change.");
  const byChange = new Map(states.map((row) => [row.changeId, row]));
  const changeIdsBySheet = new Map<string, string[]>();
  const changes = drawingRevisionSheetLinks(model, review).map((change) => {
    const chosen = byChange.get(change.changeId);
    if (!chosen) throw new Error("A disposition names another drawing review or leaves one of these changes unresolved.");
    if (chosen.state === "deferred" || change.kind === "ambiguous") throw new Error("Resolve deferred or ambiguous drawing changes before preparing this issue.");
    const changed = change.impacts.filter((row) => row.currentVersion !== row.reviewedVersion)
      .map(({ elementId, currentVersion }) => ({ elementId, version: currentVersion }));
    const rechecked = [...(chosen.confirmedImpacts ?? [])].sort((a, b) => compare(a.elementId, b.elementId));
    if (!matches(changed, rechecked)) throw new Error("A native impact changed after drawing review. Confirm its exact current record version in this disposition.");
    if (!unique(chosen.sheetIds) || (chosen.state === "reissue" ? !chosen.sheetIds.length : chosen.sheetIds.length > 0) ||
        change.linkedSheets.some(({ sheetId }) => !chosen.sheetIds.includes(sheetId))) {
      throw new Error("Name the exact reissue sheets, including every authored linked sheet. A no-sheet change cannot leave a linked sheet out.");
    }
    for (const sheetId of chosen.sheetIds) {
      liveSheet(model, sheetId);
      changeIdsBySheet.set(sheetId, [...(changeIdsBySheet.get(sheetId) ?? []), change.changeId]);
    }
    return { ...change, disposition: chosen.state, publicReason: chosen.reason, sheetIds: [...chosen.sheetIds].sort(compare) };
  });
  if (changeIdsBySheet.size === 0) throw new Error("There are no reviewed changed sheets to prepare as a new issue.");
  const sheets = [...changeIdsBySheet].sort(([a], [b]) => compare(a, b)).map(([id, changeIds]) => {
    const { number, title } = liveSheet(model, id);
    return { id, number, title, changeIds };
  });
  if (companion && (companion.before.source.format !== "pdf" || companion.after.source.format !== "pdf" ||
      companion.before.source.key !== review.before.source.key || companion.after.source.key !== review.after.source.key ||
      companion.before.source.revision !== review.before.source.revision || companion.after.source.revision !== review.after.source.revision ||
      !matches(companion.before.frame, review.before.frame) || !matches(companion.after.frame, review.after.frame))) {
    throw new Error("The paired PDF pins do not match the old and current reviewed drawing revisions.");
  }
  return revisionIssueIndexSchema.parse({ schema: "drawing-revision-index/v1", modelId: model.modelId, modelRevision: model.revision,
    snapshotDigest: hash(model), reviewId: review.id, primary: { before: review.before, after: review.after },
    ...(companion ? { companion } : {}), changes, sheets, coverage: "authored_view_links_and_explicit_review" });
}

export function assertRevisionIssueScope(index: RevisionIssueIndex, manifest: {
  readonly modelId: string; readonly modelRevision: number; readonly snapshotDigest: string;
  readonly sources: readonly { readonly key: string; readonly revision: string; readonly digest: string }[];
  readonly sheets: readonly { readonly id: string; readonly number: string; readonly title: string }[];
}): void {
  const { key, revision, digest: sourceDigest } = index.primary.after.source;
  const sheets = (list: typeof manifest.sheets) => list.map(({ id, number, title }) => ({ id, number, title })).sort((a, b) => compare(a.id, b.id));
  if (index.modelId !== manifest.modelId || index.modelRevision !== manifest.modelRevision || index.snapshotDigest !== manifest.snapshotDigest ||
      !matches(sheets(index.sheets), sheets(manifest.sheets)) ||
      !manifest.sources.some((source) => source.key === key && source.revision === revision && source.digest === sourceDigest) ||
      manifest.sources.some((source) => source.key === key && (source.revision !== revision || source.digest !== sourceDigest))) {
    throw new Error("The issue selection must match the reviewed changed sheet set and the current original drawing citation.");
  }
}
