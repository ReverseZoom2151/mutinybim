import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { documentEvidenceOf } from "../graph/document-evidence";
import type { ModelState } from "../types";
import { questionAt } from "./element";
import { answersTo } from "./records";
import { samePerson } from "./thread";
import type { Question, QuestionExternalRef } from "./types";

const ASSIGNMENT = "mutiny.review-assignment";
const INPUT = "mutiny.review-input";
const REQUEST = "mutiny.review-request";

const digest = (domain: string, value: unknown): string => `sha256:${sha256HexOf(canonicalJson([domain, 1, value]))}`;

export interface NamedQuestionReviewRequest {
  readonly assignmentDigest: string;
  readonly inputDigest: string;
  readonly requestDigest: string;
  readonly pdf: { readonly digest: string; readonly page: number };
}

export interface NamedQuestionReviewReport {
  readonly questionId: string;
  readonly assignment: { readonly label: string; readonly reviewer: { readonly provider: string; readonly subject: string } } | null;
  readonly request: NamedQuestionReviewRequest | null;
  readonly status: "unassigned" | "waiting_for_reviewable_evidence" | "awaiting_response" | "response_recorded";
  readonly responses: readonly {
    readonly answerId: string;
    readonly decidedAt: string;
    readonly outcome: string;
    readonly requestDigest: string;
    readonly status: "no_current_request" | "assignment_changed" | "input_changed" | "current";
  }[];
}

/** Bind the current native named addressee and exact saved source. Writing is a separate, authorized action. */
export function namedQuestionReviewRequest(model: ModelState, q: Question): NamedQuestionReviewRequest | undefined {
  const reviewer = q.askOfAuthor;
  if (reviewer?.kind !== "person" || q.status === "withdrawn" || q.keptClosed) return undefined;
  const pdfs = (q.evidence ?? []).map(documentEvidenceOf).filter((e) => e?.locator.kind === "pdf_page");
  const latest = pdfs.at(-1);
  if (latest?.reading !== "direct" || latest.locator.kind !== "pdf_page") return undefined;
  const ids = [...new Set([...q.anchor.elementIds, ...(q.anchor.point ? [q.anchor.point.levelId] : [])])].sort();
  const anchored = ids.map((id) => model.elements[id]);
  if (anchored.some((el) => !el)) return undefined;
  const assignmentDigest = digest(ASSIGNMENT, {
    modelId: model.modelId ?? null,
    questionId: q.id,
    label: q.askOf,
    reviewer: [reviewer.provider, reviewer.subject],
    // Forwarding away and back still establishes a new assignment.
    forwardCount: q.formerAddressees?.length ?? 0,
  });
  const inputDigest = digest(INPUT, {
    modelId: model.modelId ?? null,
    questionId: q.id,
    type: q.type,
    text: q.text,
    anchor: q.anchor,
    revisions: anchored.map((el) => [el!.id, el!.version]),
    // Include the ordered PDF inputs, never the record's private metadata or its revision.
    evidence: pdfs,
  });
  return {
    assignmentDigest,
    inputDigest,
    requestDigest: digest(REQUEST, [assignmentDigest, inputDigest]),
    pdf: { digest: latest.digest, page: latest.locator.page },
  };
}

export function namedQuestionReviewRefs(request: NamedQuestionReviewRequest): readonly QuestionExternalRef[] {
  return [
    { provider: ASSIGNMENT, ref: request.assignmentDigest },
    { provider: INPUT, ref: request.inputDigest },
    { provider: REQUEST, ref: request.requestDigest },
  ];
}

/** Report actual recorded responses only. This returns neither source bytes nor private notes. */
export function reviewNamedQuestionAssignment(model: ModelState, questionId: string): NamedQuestionReviewReport | null {
  const q = questionAt(model.elements, questionId);
  if (!q) return null;
  const person = q.askOfAuthor?.kind === "person" ? q.askOfAuthor : undefined;
  const assignment = person ? { label: q.askOf, reviewer: { provider: person.provider, subject: person.subject } } : null;
  const request = namedQuestionReviewRequest(model, q) ?? null;
  const responses = answersTo(model.elements, q.id).flatMap(({ id, answer }) => {
    const ref = (provider: string) => answer.externalRefs?.find((r) => r.provider === provider)?.ref;
    const requestDigest = ref(REQUEST);
    if (!requestDigest) return [];
    const status: NamedQuestionReviewReport["responses"][number]["status"] = !request ? "no_current_request"
      : ref(ASSIGNMENT) !== request.assignmentDigest || !person || answer.author?.kind !== "person" || !samePerson(person, answer.author) ? "assignment_changed"
        : ref(INPUT) !== request.inputDigest || requestDigest !== request.requestDigest ? "input_changed"
          : "current";
    return [{ answerId: id, decidedAt: answer.at, outcome: answer.outcome, requestDigest, status }];
  });
  const status = !assignment ? "unassigned" : !request ? "waiting_for_reviewable_evidence"
    : responses.some((r) => r.status === "current") ? "response_recorded" : "awaiting_response";
  return { questionId: q.id, assignment, request, status, responses };
}
