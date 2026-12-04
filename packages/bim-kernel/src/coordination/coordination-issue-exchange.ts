// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { coordinationStanding, type CoordinationInput, type CoordinationRegisterItem } from "./coordination-register";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const word = z.string().min(1).max(200).refine((value) => Boolean(value.trim()), "Use a nonempty value.");
const prose = z.string().min(1).max(2000).refine((value) => Boolean(value.trim()), "Use nonempty text.");
const stamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/)
  .refine((value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace(/\.000Z$/, "Z") === value.replace(/\.000Z$/, "Z"), "Use a real UTC time.");
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const frame = z.object({ modelId: word, levelId: word }).strict();
const coordinate = z.number().finite().max(1e8).min(-1e8);
const point = z.object({ x: coordinate, y: coordinate, z: coordinate }).strict();
const evidence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("element"), modelId: word, lineageId: word, elementId: word, modelRevision: revision, elementVersion: revision }).strict(),
  z.object({ kind: z.literal("drawing"), pin: z.object({ source: z.object({ key: word, revision: word, digest,
    format: z.enum(["dxf", "pdf"]).optional() }).strict(), receiptId: word, coordinateSetupId: word, frame }).strict(),
    feature: z.object({ receiptId: word, featureId: word, localKey: word, handle: word.optional() }).strict().optional() }).strict(),
]);
const view = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("camera"), eyeMm: point, targetMm: point, up: point }).strict(),
  z.object({ kind: z.literal("page"), evidenceIndex: z.number().int().min(0).max(63),
    page: z.number().int().min(1).max(10000), u: z.number().finite().min(0).max(1), v: z.number().finite().min(0).max(1) }).strict(),
]);
const standing = z.enum(["open", "accepted", "rejected", "stale"]);
const packetBody = z.object({
  schema: z.literal("coordination-issue-exchange/v1"),
  item: z.object({ id: word, kind: z.enum(["finding", "opening"]), basis: digest, version: revision, ownerId: word, discipline: word,
    status: standing }).strict(),
  frame, view, evidence: z.array(evidence).min(1).max(64), publicTitle: word, publicNote: prose, preparedBy: word, preparedAt: stamp,
}).strict();
const packetSchema = packetBody.extend({ sha256: digest });
export const coordinationIssueSelectionSchema = z.object({
  publicTitle: word, publicNote: prose, preparedBy: word, preparedAt: stamp, view,
  /** Unique indices in the item basis's canonical input order. The page locator indexes the selected list, not the full basis. */
  evidenceIndices: z.array(z.number().int().min(0)).min(1).max(64),
}).strict();
const dispositions = z.enum(["acknowledged", "needs_changes", "proposed_resolution"]);
export const coordinationIssueResponseDraftSchema = z.object({
  responseId: word, assertedResponder: word, respondedAt: stamp, disposition: dispositions, publicMessage: prose,
}).strict();
const responseBody = coordinationIssueResponseDraftSchema.extend({
  schema: z.literal("coordination-issue-response/v1"), packet: digest, itemId: word, basis: digest, itemVersion: revision,
}).strict();
const responseSchema = responseBody.extend({ sha256: digest });

export type CoordinationIssuePacket = z.infer<typeof packetSchema>;
export type CoordinationIssueSelection = z.infer<typeof coordinationIssueSelectionSchema>;
export type CoordinationIssueResponse = z.infer<typeof responseSchema>;
export type CoordinationIssueResponseDraft = z.infer<typeof coordinationIssueResponseDraftSchema>;
export interface CoordinationExchangeArchive {
  readonly packets: readonly CoordinationIssuePacket[];
  readonly responses: readonly CoordinationIssueResponse[];
}
export const EMPTY_COORDINATION_EXCHANGE: CoordinationExchangeArchive = { packets: [], responses: [] };
const MAX_EXCHANGE = 2000;
const seal = (body: object) => `sha256:${sha256HexOf(canonicalize(body))}`;

function assertView(body: z.infer<typeof packetBody>): void {
  for (const ref of body.evidence) {
    if (ref.kind === "drawing" && ref.feature && ref.feature.receiptId !== ref.pin.receiptId) {
      throw new Error("A drawing feature must cite its own drawing receipt.");
    }
  }
  if (body.view.kind === "page") {
    const ref = body.evidence[body.view.evidenceIndex];
    if (ref?.kind !== "drawing" || ref.pin.source.format !== "pdf" ||
        ref.pin.frame.modelId !== body.frame.modelId || ref.pin.frame.levelId !== body.frame.levelId) {
      throw new Error("A page locator needs the selected pin of a PDF in this issue's reviewed model and level.");
    }
  } else {
    const { eyeMm: a, targetMm: b, up: c } = body.view;
    const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
    const width = Math.hypot(x, y, z) * Math.hypot(c.x, c.y, c.z);
    if (width <= 0 || Math.hypot(y * c.z - z * c.y, z * c.x - x * c.z, x * c.y - y * c.x) <= width * 1e-8) {
      throw new Error("Set a non-degenerate camera direction and up vector in the issue's model frame.");
    }
  }
}

export function readCoordinationIssuePacket(value: unknown): CoordinationIssuePacket {
  const { sha256, ...body } = packetSchema.parse(value);
  if (sha256 !== seal(body)) throw new Error("The packet no longer matches its saved digest.");
  assertView(body);
  return { ...body, sha256 };
}

/** Project only user-selected public text, location and pinned evidence. Never copy a decision's note or the full native record. */
export function prepareCoordinationIssuePacket(item: CoordinationRegisterItem, current: readonly CoordinationInput[], value: unknown): CoordinationIssuePacket {
  const selection = coordinationIssueSelectionSchema.parse(value);
  if (new Set(selection.evidenceIndices).size !== selection.evidenceIndices.length ||
    selection.evidenceIndices.some((index) => !item.basis.inputs[index])) throw new Error("Choose unique evidence entries from this item.");
  const basis = item.basis;
  const body = packetBody.parse({ schema: "coordination-issue-exchange/v1",
    item: { id: basis.id, kind: basis.kind, basis: item.basisId, version: item.version, ownerId: basis.ownerId, discipline: basis.discipline,
      status: coordinationStanding(item, current).status },
    frame: { modelId: basis.location.modelId, levelId: basis.location.levelId }, view: selection.view,
    evidence: selection.evidenceIndices.map((index) => basis.inputs[index]!),
    publicTitle: selection.publicTitle, publicNote: selection.publicNote, preparedAt: selection.preparedAt, preparedBy: selection.preparedBy,
  });
  assertView(body);
  return { ...body, sha256: seal(body) };
}

export function readCoordinationIssueResponse(value: unknown): CoordinationIssueResponse {
  const { sha256, ...body } = responseSchema.parse(value);
  if (sha256 !== seal(body)) throw new Error("The response no longer matches its saved digest.");
  return { ...body, sha256 };
}

export function prepareCoordinationIssueResponse(value: unknown, draft: unknown): CoordinationIssueResponse {
  const packet = readCoordinationIssuePacket(value);
  const supplied = coordinationIssueResponseDraftSchema.parse(draft);
  const body = responseBody.parse({ ...supplied, schema: "coordination-issue-response/v1", packet: packet.sha256,
    itemId: packet.item.id, basis: packet.item.basis, itemVersion: packet.item.version });
  return { ...body, sha256: seal(body) };
}

export function rememberCoordinationIssuePacket(archive: CoordinationExchangeArchive, value: unknown): CoordinationExchangeArchive {
  const packet = readCoordinationIssuePacket(value);
  if (archive.packets.some((row) => row.sha256 === packet.sha256)) return archive;
  if (archive.packets.length >= MAX_EXCHANGE) throw new Error("This local project already has 2,000 reviewed packets.");
  return { ...archive, packets: [...archive.packets, packet] };
}

/** Import a response as evidence under its original issue. This returns no authority to change register standing. */
export function receiveCoordinationIssueResponse(archive: CoordinationExchangeArchive, register: readonly CoordinationRegisterItem[],
  current: readonly CoordinationInput[], value: unknown) {
  const response = readCoordinationIssueResponse(value);
  const stored = archive.packets.find((candidate) => candidate.sha256 === response.packet);
  if (!stored) throw new Error("This response does not name a packet prepared by this local project.");
  const packet = readCoordinationIssuePacket(stored);
  if (packet.item.id !== response.itemId || packet.item.basis !== response.basis || packet.item.version !== response.itemVersion) {
    throw new Error("The response does not point to this packet's exact issue and basis.");
  }
  const item = register.find((row) => row.basis.id === response.itemId);
  if (!item) throw new Error("The packet's original coordination item is no longer in this register.");
  const freshness = item.basisId === response.basis && item.version === response.itemVersion && coordinationStanding(item, current).status !== "stale"
    ? "current_basis" as const : "prior_or_stale_basis" as const;
  const existing = archive.responses.find((row) => row.packet === response.packet && row.responseId === response.responseId);
  if (existing) {
    if (readCoordinationIssueResponse(existing).sha256 !== response.sha256) throw new Error("A different response already uses this ID for the packet.");
    return { archive, response, itemId: item.basis.id, freshness, status: "already_recorded" as const };
  }
  if (archive.responses.length >= MAX_EXCHANGE) throw new Error("This local project already has 2,000 recorded responses.");
  return { archive: { ...archive, responses: [...archive.responses, response] }, response, itemId: item.basis.id, freshness, status: "recorded" as const };
}

/** Verify files or persisted state at the host boundary, including packet/response linkage. */
export function readCoordinationExchangeArchive(value: unknown): CoordinationExchangeArchive {
  if (value === undefined) return EMPTY_COORDINATION_EXCHANGE;
  const raw = z.object({ packets: z.array(packetSchema).max(MAX_EXCHANGE), responses: z.array(responseSchema).max(MAX_EXCHANGE) }).strict().parse(value);
  const packets = raw.packets.map(readCoordinationIssuePacket);
  const byDigest = new Map(packets.map((packet) => [packet.sha256, packet]));
  if (byDigest.size !== packets.length) throw new Error("The local project repeats a coordination issue packet.");
  const ids = new Set<string>();
  const responses = raw.responses.map((candidate) => {
    const response = readCoordinationIssueResponse(candidate);
    const packet = byDigest.get(response.packet);
    if (!packet || packet.item.id !== response.itemId || packet.item.basis !== response.basis || packet.item.version !== response.itemVersion) {
      throw new Error("A local response is not linked to its original packet and issue basis.");
    }
    const key = canonicalize([response.packet, response.responseId]);
    if (ids.has(key)) throw new Error("The local project repeats a coordination response.");
    ids.add(key);
    return response;
  });
  return { packets, responses };
}
