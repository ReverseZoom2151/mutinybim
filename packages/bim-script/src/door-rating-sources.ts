import {
  blockingOpenQuestions, documentEvidenceOf, documentIndex, elementsOfKind, fieldProviderRegistry, MAIN_LINEAGE, recordValidityOf, resolveViewProps, viewShowsQuestion, type ModelState,
} from "@permitzip/bim-kernel";
import { dispositionIndex, dispositionStanding, questionFindingRef } from "@permitzip/bim-kernel/findings";
import { ratingSourceOf } from "@permitzip/bim-kernel/rated-routes";
import { openSchedule, scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import type { ScriptContext } from "./context";
import { sliceAsModel } from "./slice";
import { onWorking, sliceOf } from "./working";

export interface DoorRatingSourcesSpec {
  readonly modelId: string;
  readonly revision: number;
  readonly scheduleViewId: string;
  readonly codeReferenceId: string;
  readonly adoptedDeterminationId: string;
  /** Up to six exact native door IDs. Marks are never used as locators. */
  readonly doorIds: readonly string[];
}

const unavailable = (reason: string) => ({ status: "unavailable" as const, reason });
const absent = (record: { id: string } | undefined) => !record || ("deleted" in record && record.deleted === true);

function readDoorRatingSources(model: ModelState, spec: DoorRatingSourcesSpec) {
  if (model.modelId !== spec.modelId || model.revision !== spec.revision) return unavailable("Read the exact saved model copy and revision again.");
  if (!spec.doorIds.length || spec.doorIds.length > 6 || new Set(spec.doorIds).size !== spec.doorIds.length) {
    return unavailable("Select one to six distinct native door IDs.");
  }
  const view = model.elements[spec.scheduleViewId];
  if (view?.kind !== "view" || view.deleted || view.viewType !== "schedule") return unavailable("Read the exact live native door schedule.");
  const props = resolveViewProps(model.elements, view).props;
  const definition = props.scheduleV2 ?? (props.schedule ? scheduleV1ToV2(props.schedule) : null);
  const ratingColumns = definition?.columns.filter((c) => c.kind === "field" && c.path === "fire_rating") ?? [];
  if (!definition || definition.presentation.kind !== "list" || !definition.itemize || ratingColumns.length !== 1) {
    return unavailable("Use an itemized list schedule with one native Fire rating field, not a formula or a heading match.");
  }
  let read;
  try {
    read = openSchedule(model, definition, { viewId: view.id, revision: model.revision, registry: fieldProviderRegistry() }).window(0, 2000);
  } catch {
    return unavailable("The exact native schedule definition could not be evaluated.");
  }
  const ratingCells = read.values.get(ratingColumns[0]!.id);
  if (ratingCells?.type !== "text") return unavailable("The native Fire rating column could not be read as text.");
  const truncated = (read.window?.totalRows ?? read.rowCount) > read.rowCount;

  const adoptionRecord = model.elements[spec.adoptedDeterminationId];
  const adopted = adoptionRecord?.kind === "determination" && !absent(adoptionRecord) ? adoptionRecord.determination : null;
  const activeAdoptions = adopted ? elementsOfKind(model.elements, "determination").filter((el) =>
    !absent(el) && el.determination.subject.kind === "model" && el.determination.key === adopted.key && el.determination.status === "recorded") : [];
  const currentAdoption = adopted?.status === "recorded" && adopted.subject.kind === "model" &&
    adopted.key.startsWith("code_of_record.") && typeof adopted.value === "string" && adopted.value.trim().length > 0 &&
    Boolean(adopted.edition?.trim()) && activeAdoptions.length === 1 &&
    recordValidityOf(model, spec.adoptedDeterminationId)?.state !== "may_not_hold" ? adopted : null;

  const ruleRecord = model.elements[spec.codeReferenceId];
  const rule = ruleRecord?.kind === "rule" && !absent(ruleRecord) ? ruleRecord.rule : null;
  const evidence = (rule?.evidence ?? []).flatMap((raw) => {
    const ev = documentEvidenceOf(raw);
    return ev ? [ev] : [];
  });
  const direct = evidence.filter((ev) => ev.reading === "direct");
  const sourceIssue = !currentAdoption ? "adopted_edition_unread_or_ambiguous" :
    !rule || !rule.citation ? "code_reference_unread" :
    rule.verification.status !== "verified" || recordValidityOf(model, spec.codeReferenceId)?.state === "may_not_hold" ? "code_reference_not_currently_verified" :
    rule.citation.instrument !== currentAdoption.value || rule.citation.edition !== currentAdoption.edition ? "different_adopted_edition" :
    !direct.length ? "specification_document_unchecked" : null;

  const items = [...spec.doorIds].sort().map((id) => {
    const door = model.elements[id];
    if (door?.kind !== "opening" || door.openingType !== "door" || absent(door)) {
      return { id, status: "not_checked" as const, missing: ["native_door_unread"] };
    }
    const host = model.elements[door.hostId];
    const validHost = host?.kind === "wall" && !absent(host) ? host : null;
    const type = validHost?.typeId ? model.elements[validHost.typeId] : undefined;
    const doorRating = ratingSourceOf(model.elements, door, "fire_resistance");
    const wallRating = validHost ? ratingSourceOf(model.elements, validHost, "fire_resistance") : null;
    const indexes = read.elementIds.flatMap((elId, i) => elId === id ? [i] : []);
    const index = indexes.length === 1 ? indexes[0]! : null;
    const cell = index !== null ? ratingCells.values[index] ?? null : null;
    const missing = [
      ...(sourceIssue ? [sourceIssue] : []),
      ...(!rule?.appliesAt?.anchors?.some((a) => a.kind === "element" && a.id === id) ? ["reference_not_anchored_to_door"] : []),
      ...(!validHost ? ["exact_host_wall_unread"] : type?.kind !== "element_type" || absent(type) ? ["exact_host_wall_type_unread"] : []),
      ...(wallRating?.typeValue == null ? ["host_type_rating_unread"] : []),
      ...(doorRating?.value == null ? ["door_rating_unread"] : []),
      ...(index === null ? [indexes.length > 1 ? "schedule_identity_ambiguous" : truncated ? "schedule_window_incomplete" : "door_not_in_schedule"] :
        typeof cell !== "string" || !cell.trim() ? ["schedule_cell_unread"] : []),
    ];
    return {
      id, status: missing.length ? "not_checked" as const : "sources_ready_for_human_review" as const, missing,
      door: { version: door.version, mark: door.mark ?? null, typeId: door.typeId ?? null, ratingHours: doorRating?.value ?? null },
      schedule: { rowKey: index !== null ? read.rowKeys[index] ?? null : null, label: cell },
      host: validHost ? { id: validHost.id, version: validHost.version, typeId: validHost.typeId ?? null,
        typeName: type?.kind === "element_type" ? type.name : null, ratingHours: wallRating?.value ?? null,
        typeRatingHours: wallRating?.typeValue ?? null, hasInstanceOverride: wallRating?.differsFromType ?? false } : null,
    };
  });

  return {
    status: items.every((r) => r.status === "sources_ready_for_human_review") ? "sources_ready_for_human_review" as const : "not_checked" as const,
    modelId: model.modelId, revision: model.revision, reviewPriority: "life_safety_source_review" as const,
    schedule: { id: view.id, version: view.version, columnId: ratingColumns[0]!.id, capturedRows: read.rowCount, truncated },
    recordedAdoption: currentAdoption ? { id: spec.adoptedDeterminationId, key: currentAdoption.key,
      instrument: currentAdoption.value, edition: currentAdoption.edition } : null,
    specification: rule ? { id: spec.codeReferenceId, citation: rule.citation, verification: rule.verification.status,
      directDocumentPins: direct.slice(0, 4), directPinCount: direct.length, documentBytesVerified: false } : null,
    items, notEvaluated: ["required_rating", "regulatory_applicability", "specification_document_contents", "field_or_code_compliance"] as const,
  };
}

/** Read the actual saved native schedule, record-backed source locators, and modeled values without deriving a minimum rating. */
export function reviewDoorRatingSources(ctx: ScriptContext, spec: DoorRatingSourcesSpec) {
  const saved = sliceOf(ctx);
  if (!saved?.complete) return unavailable("Load a complete saved model before reviewing the door sources.");
  // The sheet, type, and adoption could all have changed in the script's
  // preview. The receipt only uses what was saved when the script started.
  return onWorking(ctx, "checks.reviewDoorRatingSources", () => readDoorRatingSources(sliceAsModel(saved), spec));
}

/** A review locator, never an instruction to dispose or approve an item. */
export interface DoorRatingHandoverSpec extends Omit<DoorRatingSourcesSpec, "doorIds"> {
  readonly doorId: string;
  readonly doorVersion: number;
  readonly sheetId: string;
  readonly sheetVersion: number;
  readonly architectureViewId: string;
  readonly questionId: string;
  readonly questionVersion: number;
}

function readDoorRatingHandover(model: ModelState, spec: DoorRatingHandoverSpec) {
  const sources = readDoorRatingSources(model, { ...spec, doorIds: [spec.doorId] });
  if (sources.status === "unavailable") return sources;
  const door = model.elements[spec.doorId];
  const sheet = model.elements[spec.sheetId];
  const question = blockingOpenQuestions(model.elements).find((q) => q.id === spec.questionId);
  if (door?.kind !== "opening" || door.openingType !== "door" || absent(door) || door.version !== spec.doorVersion ||
    sheet?.kind !== "sheet" || absent(sheet) || sheet.version !== spec.sheetVersion ||
    !question || absent(question) || question.version !== spec.questionVersion) {
    return unavailable("Read the exact saved door, handover sheet, and open blocking question and their versions again.");
  }
  if (![door.id, spec.codeReferenceId].every((id) => question.anchor.elementIds.some((anchor) => anchor === id))) {
    return unavailable("Use a question explicitly anchored to this door and the saved fire source.");
  }
  const placements = documentIndex(model).viewportsBySheet.get(sheet.id) ?? [];
  const schedulePlacements = placements.filter((p) => !p.deleted && p.viewId === sources.schedule.id);
  const planPlacements = placements.filter((p) => !p.deleted && p.viewId === spec.architectureViewId);
  const plan = model.elements[spec.architectureViewId];
  if (schedulePlacements.length !== 1 || planPlacements.length !== 1 || plan?.kind !== "view" || plan.deleted || plan.viewType !== "floor_plan" ||
    resolveViewProps(model.elements, plan).props.discipline !== "architecture" ||
    !viewShowsQuestion(model, plan, { ...question, anchor: { elementIds: [door.id] } })) {
    return unavailable("Find the one saved schedule and one Architecture plan showing this exact door on the handover sheet.");
  }
  const placement = schedulePlacements[0]!;
  const planPlacement = planPlacements[0]!;
  const finding = questionFindingRef(question, { model, lineageId: MAIN_LINEAGE });
  const index = dispositionIndex(model.elements);
  const standing = dispositionStanding(finding, index);
  const held = standing.state === "disposed" && standing.disposition.sourceVersion === finding.source.version ?
    index.byFinding.get(finding.id)?.find((item) => item.disposition === standing.disposition) : undefined;
  const recordId = held?.recordId;
  const decisionRecord = recordId ? model.elements[recordId] : undefined;
  const row = sources.items[0];
  const schedule = model.elements[sources.schedule.id];
  const templates = [plan, schedule].flatMap((view) => view?.kind === "view" && view.props?.viewTemplateId ? [view.props.viewTemplateId] : []);
  const dependencies = [door.id, sheet.id, question.id, placement.id, plan.id, planPlacement.id, sources.schedule.id, spec.codeReferenceId,
    spec.adoptedDeterminationId, ...templates, ...(row && "host" in row && row.host ? [row.host.id, row.host.typeId] : [])];
  // The question source version is 1 even when its anchors or evidence change.
  // Use authored markers where present to withhold records after a known edit.
  // A geometry or document record may lack that marker. Do not equate any
  // finding disposition with a review of the exact current input versions.
  const inputs = dependencies.map((id) => id ? model.elements[id] : undefined);
  const decidedAtRevision = held?.recordedRevision;
  const disposition = sources.status === "sources_ready_for_human_review" && held && decidedAtRevision != null && decidedAtRevision <= model.revision &&
    decisionRecord && !absent(decisionRecord) && inputs.every((e) => e && Object.values(e.authoredRev).every((rev) => rev <= decidedAtRevision)) ?
    { status: "saved_human_kind_record" as const, id: decisionRecord.id, version: decisionRecord.version,
      recordedRevision: decidedAtRevision, action: held.disposition.action, scope: "main_record_only" as const, inputVersionBinding: "not_recorded" as const } :
    { status: "no_matching_saved_record" as const };
  return {
    status: "review_path_read" as const, modelId: model.modelId, revision: model.revision, sources,
    sheet: { id: sheet.id, version: sheet.version, number: sheet.number, title: sheet.title,
      viewportId: placement.id, viewportVersion: placement.version },
    architectureView: { id: plan.id, version: plan.version, viewportId: planPlacement.id, viewportVersion: planPlacement.version },
    question: { id: question.id, version: question.version, number: question.number },
    finding: { id: finding.id, source: finding.source, severity: finding.severity }, disposition,
    notEvaluated: ["author_identity", "disposition_applicability", "approval", "sheet_issue", "life_safety_or_field_compliance"] as const,
  };
}

/** Join the saved fire source, native door issue and sheet without writing or approving anything. */
export function reviewDoorRatingHandover(ctx: ScriptContext, spec: DoorRatingHandoverSpec) {
  const saved = sliceOf(ctx);
  if (!saved?.complete) return unavailable("Load a complete saved model before reviewing the door handover.");
  return onWorking(ctx, "checks.reviewDoorRatingHandover", () => readDoorRatingHandover(sliceAsModel(saved), spec));
}
