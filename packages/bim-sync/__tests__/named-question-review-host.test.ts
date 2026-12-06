/** @jest-environment node */
import { reviewNamedQuestionAssignment, type Actor, type Command, type DocumentEvidenceAnchor } from "@permitzip/bim-kernel";
import { agentActor, authorizeConnection, clientProtocol, InMemoryModelMemberStore, NativeModelAuthorizer, type ServerMessage } from "../src";
import { attach, settle, startHost } from "./support/b8-branch-host";

const MODEL = "site-1";
const QUESTION = "review-question";
const LEAD = "11111111-1111-4111-8111-111111111111";
const FIRST = "22222222-2222-4222-8222-222222222222";
const NEXT = "33333333-3333-4333-8333-333333333333";
const VIEWER = "44444444-4444-4444-8444-444444444444";
const human = (id: string, name: string): Actor => ({ id, name, kind: "human" });
const person = (subject: string) => ({ provider: "unsigned", subject });
const source = (digit: string, page: number): DocumentEvidenceAnchor => ({ assetRef: "coordination-sheet", digest: `sha256:${digit.repeat(64)}`, reading: "direct", locator: { kind: "pdf_page", page } });

it("keeps review assignment, evidence revision, named decision and existing model edit permission distinct at the host", async () => {
  const host = await startHost();
  const members = new InMemoryModelMemberStore();
  members.set(MODEL, LEAD, "editor");
  members.set(MODEL, FIRST, "editor");
  members.set(MODEL, NEXT, "editor");
  members.set(MODEL, VIEWER, "viewer");
  const auth = new NativeModelAuthorizer(members);
  let commandNo = 0;
  async function connect(actor: Actor, userId = actor.id) {
    const admission = await authorizeConnection(auth, { actor, verifiedUserId: userId, token: "test", modelId: MODEL });
    if (!admission.ok) throw new Error(admission.reason);
    const { principal } = admission;
    // Send commands at the authority itself, bypassing local prediction. An old request
    // digest can be replayed against the current revision, not masked by a base conflict.
    const replies: ServerMessage[] = [];
    const conn = { id: actor.id, send: (msg: string) => replies.push(JSON.parse(msg) as ServerMessage) };
    host.main.hub.join(conn, principal);
    await host.main.hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1, modelId: MODEL, protocol: clientProtocol() }));
    const send = async (command: Command) => {
      const idempotencyKey = `review-command-${++commandNo}`;
      await host.main.hub.handle(conn, JSON.stringify({ type: "command", request: {
        actor, command, idempotencyKey, baseRevision: (await host.main.store.head()).revision,
      } }));
      const reply = replies.find((message): message is Extract<ServerMessage, { type: "outcome" }> => message.type === "outcome" && message.idempotencyKey === idempotencyKey);
      if (!reply) throw new Error(`Missing command outcome: ${JSON.stringify(replies)}`);
      return reply.outcome;
    };
    return { principal, send };
  }
  const lead = await connect(human(LEAD, "Lead"));
  const first = await connect(human(FIRST, "First"));
  const next = await connect(human(NEXT, "Next"));
  const viewer = await connect(human(VIEWER, "Viewer"));
  const firstAgent = await connect(agentActor(FIRST, "review-run", "First's agent"), FIRST);
  const snapshot = () => host.main.store.head();
  const report = async () => reviewNamedQuestionAssignment(await snapshot(), QUESTION)!;
  const addEvidence = (evidence: DocumentEvidenceAnchor) => lead.send({ type: "attach_record_evidence", recordId: QUESTION, evidence });
  const forward = (to: string) => lead.send({ type: "forward_question", questionId: QUESTION, askOf: "Mechanical review", askOfAuthor: person(to) });
  const answer = (requestDigest: string) => ({ type: "answer_question" as const, questionId: QUESTION, answer: "Reviewed the current route.", reviewedRequestDigest: requestDigest, at: "2001-01-01T00:00:00Z" });
  const committed = async (outcome: ReturnType<typeof lead.send>) => {
    const result = await outcome;
    if (result.status !== "committed") throw new Error(JSON.stringify(result));
  };

  await committed(lead.send({ type: "add_question", questions: [{ questionId: QUESTION, text: "Review the revised supply route", askOf: "Mechanical review", askOfAuthor: person(VIEWER), anchor: { elementIds: ["sd-1"] } }] }));
  expect(await report()).toMatchObject({ assignment: { reviewer: { subject: VIEWER } }, status: "waiting_for_reviewable_evidence", responses: [] });
  await committed(addEvidence(source("a", 1)));
  const viewerReport = (await report()).request!;
  const viewerClient = attach(host.main.hub, human(VIEWER, "Viewer"), "viewer-read", { canWrite: viewer.principal.canWrite, modelId: MODEL });
  try {
    await settle();
    const read = viewerClient.client.confirmedModel()!;
    expect(reviewNamedQuestionAssignment(read, QUESTION)).toMatchObject({ status: "awaiting_response", request: viewerReport });
    expect(await viewer.send(answer(viewerReport.requestDigest))).toMatchObject({ status: "rejected", error: { code: "forbidden" } });
    expect((await snapshot()).revision).toBe(read.revision);
  } finally { viewerClient.client.dispose(); }

  await committed(forward(FIRST));
  const original = (await report()).request!;
  expect(await firstAgent.send(answer(original.requestDigest))).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("Only the named reviewer") } });
  await committed(first.send(answer(original.requestDigest)));
  const firstResponse = (await report()).responses[0]!;
  expect(await report()).toMatchObject({ status: "response_recorded", responses: [{ status: "current", requestDigest: original.requestDigest }] });
  expect(firstResponse.decidedAt).not.toBe("2001-01-01T00:00:00Z");
  await committed(lead.send({ type: "set_record_notes", recordId: QUESTION, publicNote: "For the coordination meeting." }));
  expect((await report()).request?.requestDigest).toBe(original.requestDigest);

  await committed(addEvidence({ ...source("b", 2), reading: "ocr_pending" }));
  expect(await report()).toMatchObject({ status: "waiting_for_reviewable_evidence", request: null });
  await committed(addEvidence(source("b", 2)));
  const revised = (await report()).request!;
  expect(revised.assignmentDigest).toBe(original.assignmentDigest);
  expect(revised.inputDigest).not.toBe(original.inputDigest);
  expect(await report()).toMatchObject({ status: "awaiting_response", responses: [{ status: "input_changed" }] });
  const before = (await snapshot()).revision;
  expect(await first.send(answer(original.requestDigest))).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("input has changed") } });
  expect((await snapshot()).revision).toBe(before);

  await committed(forward(NEXT));
  const reassigned = (await report()).request!;
  expect(reassigned.inputDigest).toBe(revised.inputDigest);
  expect(reassigned.assignmentDigest).not.toBe(revised.assignmentDigest);
  expect(await report()).toMatchObject({ status: "awaiting_response", responses: [{ status: "assignment_changed" }] });
  expect(await first.send(answer(reassigned.requestDigest))).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("Only the named reviewer") } });
  await committed(lead.send({ type: "answer_question", questionId: QUESTION, answer: "Ordinary clarification." }));
  expect(await report()).toMatchObject({ status: "awaiting_response", responses: [{ status: "assignment_changed" }] });
  await committed(next.send(answer(reassigned.requestDigest)));
  expect(await report()).toMatchObject({ status: "response_recorded", responses: [{ status: "assignment_changed" }, { status: "current" }] });
  await committed(lead.send({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 301 }));
  expect(await report()).toMatchObject({ status: "awaiting_response", responses: [{ status: "assignment_changed" }, { status: "input_changed" }] });

  await committed(forward(FIRST));
  expect((await report()).request!.assignmentDigest).not.toBe(original.assignmentDigest);
  expect((await report()).status).toBe("awaiting_response");
});
