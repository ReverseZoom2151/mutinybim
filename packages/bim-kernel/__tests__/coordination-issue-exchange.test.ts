import {
  acceptedCoordinationOpenings, asElementId, decideCoordinationItem, EMPTY_COORDINATION_EXCHANGE,
  prepareCoordinationIssuePacket, prepareCoordinationIssueResponse, readCoordinationExchangeArchive, readCoordinationIssuePacket,
  receiveCoordinationIssueResponse, rememberCoordinationIssuePacket, trackCoordinationItem,
  type CoordinationInput,
} from "../src";

const frame = { modelId: "coordination-demo", levelId: "roof" };
const position = { x: 900, y: 1200, z: 1500 };
const host = { modelId: frame.modelId, lineageId: "mechanical-line", elementId: asElementId("wall") };
const native = { ...host, kind: "element", modelRevision: 7, elementVersion: 4 } as const;
const drawing = { kind: "drawing", pin: { source: { key: "structure/S-102", revision: "B", format: "pdf",
  digest: `sha256:${"a".repeat(64)}` }, frame, coordinateSetupId: "structure-setup", receiptId: "structure-receipt" } } as const;
const current = [native, drawing];
const item = trackCoordinationItem({ kind: "opening", id: "opening-17", title: "Not shared: coordination working title",
  ownerId: "review-lead", discipline: "mechanical", location: { ...frame, atMm: position },
  opening: { mark: "EX-17", host, profile: { kind: "circle", diameterMm: 125 } }, inputs: current,
  origin: { reviewId: "local-only-review", changeId: "local-only-change" } });
const at = "2026-01-01T10:00:00Z";
const selection = { publicTitle: "EX-17 | sleeve position review", publicNote: "Please review the shown position.",
  preparedBy: "Sample Coordinator", preparedAt: at, evidenceIndices: [0],
  view: { kind: "page", evidenceIndex: 0, page: 2, u: 0.3, v: 0.4 } };
const draft = { responseId: "review-1", assertedResponder: "Sample Structure Reviewer", respondedAt: "2026-01-01T11:00:00Z",
  disposition: "proposed_resolution", publicMessage: "Position proposed against the cited source." };

it("shares only explicitly chosen evidence and text, from the exact PDF and basis", () => {
  const decided = decideCoordinationItem(item, { kind: "accepted", expectedBasisId: item.basisId, expectedVersion: 0,
    decidedBy: "Not shared: local approver", decidedAt: at, note: "Not shared: local decision reason" }, current);
  const packet = prepareCoordinationIssuePacket(decided, current, selection);
  expect(packet).toMatchObject({ item: { id: "opening-17", basis: decided.basisId, version: 1, status: "accepted", ownerId: "review-lead", discipline: "mechanical" },
    frame, view: selection.view, evidence: [drawing] });
  expect(JSON.stringify(packet)).not.toMatch(/Not shared|local-only|mechanical-line|diameterMm/);
  expect(readCoordinationIssuePacket(JSON.parse(JSON.stringify(packet)))).toEqual(packet);
  expect(() => readCoordinationIssuePacket({ ...packet, publicTitle: "Altered title" })).toThrow(/no longer matches/i);
  expect(() => prepareCoordinationIssuePacket(decided, current, { ...selection, evidenceIndices: [1] })).toThrow(/selected pin of a PDF/i);
  expect(() => prepareCoordinationIssuePacket(decided, current, { ...selection, evidenceIndices: [0, 0] })).toThrow(/unique evidence/i);
  expect(() => prepareCoordinationIssuePacket(decided, current, { ...selection,
    view: { kind: "camera", eyeMm: position, targetMm: position, up: { x: 0, y: 0, z: 1 } } })).toThrow(/non-degenerate/i);
});

it("reattaches a portable response idempotently and keeps an unapproved opening out of the schedule", () => {
  const before = JSON.stringify(item);
  const packet = prepareCoordinationIssuePacket(item, current, selection);
  const archive = rememberCoordinationIssuePacket(EMPTY_COORDINATION_EXCHANGE, packet);
  const reply = prepareCoordinationIssueResponse(packet, draft);
  expect(() => receiveCoordinationIssueResponse(EMPTY_COORDINATION_EXCHANGE, [item], current, reply)).toThrow(/packet prepared by this local project/i);
  expect(() => receiveCoordinationIssueResponse(archive, [item], current, { ...reply, itemId: "another-opening" })).toThrow(/no longer matches/i);
  const saved = receiveCoordinationIssueResponse(archive, [item], current, reply);
  expect(saved).toMatchObject({ itemId: "opening-17", freshness: "current_basis", status: "recorded", response: reply });
  const roundTrip = readCoordinationExchangeArchive(JSON.parse(JSON.stringify(saved.archive)));
  const repeated = receiveCoordinationIssueResponse(roundTrip, [item], current, reply);
  expect(repeated.status).toBe("already_recorded");
  expect(repeated.archive).toBe(roundTrip);
  expect(roundTrip.responses).toEqual([reply]);
  expect(JSON.stringify(item)).toBe(before);
  expect(acceptedCoordinationOpenings([item], current)).toEqual([]);
  expect(() => receiveCoordinationIssueResponse(roundTrip, [item], current,
    prepareCoordinationIssueResponse(packet, { ...draft, publicMessage: "Different answer with the same response ID." }))).toThrow(/different response/i);
  const changed: readonly CoordinationInput[] = [{ ...native, elementVersion: 5 }, drawing];
  const stale = receiveCoordinationIssueResponse(roundTrip, [item], changed, reply);
  expect(stale).toMatchObject({ freshness: "prior_or_stale_basis", status: "already_recorded" });
  expect(stale.archive).toBe(roundTrip);
});
