// SPDX-License-Identifier: Apache-2.0
//
// Part of permitzip/mutinybim#3505: bind an action to the page document the
// look saw.
//
// If the page navigates, reloads or swaps a frame between a look and an
// input, the input lands on a different document. Each browser look records
// the main frame id, its loader id and its URL, and, for an action inside a
// frame, that frame's own ids. Just before input the driver reads them again
// and `checkDocument(seen, live)` compares the two:
//
// - A new loader id, or a new main frame id, is `stale_document`.
// - A frame action is bound to its own frame: another frame, or the same
//   frame with a new loader id, is `stale_document`. A main frame action that
//   is read back as a frame action is refused too.
// - An id or URL that was not read is `document_unread`. A missing field is
//   never taken as a match.
// - A same-document change (a hash change or a history push keeps the loader
//   id) is reported, not refused. Whether it should be stale is the issue's
//   open question 3, so this module only names it.
//
// Every refusal is `not_delivered`: nothing was sent, so the loop takes a new
// look and never guesses. Refusals report the `stale_target` outcome, which
// `verdictFor` in `action-retry-safety.ts` turns into `look_again`. Messages
// never quote a URL, since one can carry a token.
//
// Outside data is checked once, here: `parseDocumentIdentity` reads a stored
// record and `readDocumentIdentity` reads the reply to CDP's
// `Page.getFrameTree`. Pure: it sends nothing and names no DevTools method of
// its own. Nothing calls it yet; a driver records the identity with each look
// and checks it before each dispatch.

import { z } from "zod";
import type { ActionOutcome } from "./action-retry-safety";

// ---------------------------------------------------------------------------
// 1. Shapes
// ---------------------------------------------------------------------------

export const DOCUMENT_REFUSAL_CODES = ["stale_document", "document_unread"] as const;
export type DocumentRefusalCode = (typeof DOCUMENT_REFUSAL_CODES)[number];

/** Longest frame or loader id accepted. CDP's ids are 32 hex characters. */
export const MAX_DOCUMENT_ID_LENGTH = 256;
/** Longest URL accepted. */
export const MAX_DOCUMENT_URL_LENGTH = 8192;
/** Most frames walked in one frame tree. */
export const MAX_FRAMES = 1024;

/** One frame's ids. A field that was not read is left out. */
export interface FrameIdentity {
  readonly frameId?: string;
  readonly loaderId?: string;
  /** The frame's full URL, fragment included. */
  readonly url?: string;
}

/**
 * The page document a look saw, or the driver reads again before input. The
 * main frame's ids, plus the ids of the frame an action targets when it is
 * not the main frame.
 */
export interface DocumentIdentity {
  readonly mainFrameId?: string;
  readonly loaderId?: string;
  /** The main frame's full URL, fragment included. */
  readonly url?: string;
  /** Present only for an action inside a frame. */
  readonly frame?: FrameIdentity;
}

export interface DocumentRefusal {
  readonly decision: "refuse";
  readonly code: DocumentRefusalCode;
  readonly message: string;
  /** Nothing was sent. */
  readonly delivery: "not_delivered";
  readonly outcome: Extract<ActionOutcome, "stale_target">;
}

export const SAME_DOCUMENT_CHANGE_KINDS = ["hash_change", "history_push"] as const;
export type SameDocumentChangeKind = (typeof SAME_DOCUMENT_CHANGE_KINDS)[number];

/** A URL change that kept the loader id. Reported, never refused. */
export interface SameDocumentChange {
  readonly frame: "main" | "frame";
  readonly kind: SameDocumentChangeKind;
}

export type DocumentCheckResult =
  | { readonly decision: "allow"; readonly changes: readonly SameDocumentChange[] }
  | DocumentRefusal;

export type DocumentReadResult =
  | { readonly ok: true; readonly identity: DocumentIdentity }
  | { readonly ok: false; readonly refusal: DocumentRefusal };

function refuse(code: DocumentRefusalCode, message: string): DocumentRefusal {
  return { decision: "refuse", code, message, delivery: "not_delivered", outcome: "stale_target" };
}

// ---------------------------------------------------------------------------
// 2. Reading at the boundary
// ---------------------------------------------------------------------------

const idSchema = z.string().min(1).max(MAX_DOCUMENT_ID_LENGTH);
const urlSchema = z.string().min(1).max(MAX_DOCUMENT_URL_LENGTH);

const frameIdentitySchema = z.looseObject({
  frameId: idSchema.optional(),
  loaderId: idSchema.optional(),
  url: urlSchema.optional(),
});

const documentIdentitySchema = z.looseObject({
  mainFrameId: idSchema.optional(),
  loaderId: idSchema.optional(),
  url: urlSchema.optional(),
  frame: frameIdentitySchema.optional(),
});

/** One frame in a `Page.getFrameTree` reply. Ids may be missing; children are walked by hand. */
const cdpFrameSchema = z.looseObject({
  id: z.string().optional(),
  loaderId: z.string().optional(),
  url: z.string().optional(),
  urlFragment: z.string().optional(),
});

const cdpFrameTreeNodeSchema = z.looseObject({
  frame: cdpFrameSchema,
  childFrames: z.array(z.unknown()).max(MAX_FRAMES - 1).optional(),
});

const cdpFrameTreeResultSchema = z.looseObject({
  frameTree: cdpFrameTreeNodeSchema,
});

function compact(fields: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

/** Checks a stored document identity record. */
export function parseDocumentIdentity(input: unknown): DocumentReadResult {
  const parsed = documentIdentitySchema.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") || "record";
    return { ok: false, refusal: refuse("document_unread", `The document identity has an invalid ${field}.`) };
  }
  const { mainFrameId, loaderId, url, frame } = parsed.data;
  const identity: DocumentIdentity = {
    ...compact({ mainFrameId, loaderId, url }),
    ...(frame !== undefined ? { frame: compact({ frameId: frame.frameId, loaderId: frame.loaderId, url: frame.url }) } : {}),
  };
  return { ok: true, identity };
}

/** A CDP id or URL that fits, or undefined so it counts as unread. */
function fitId(value: string | undefined): string | undefined {
  return idSchema.safeParse(value).success ? value : undefined;
}

function fullUrl(frame: z.infer<typeof cdpFrameSchema>): string | undefined {
  if (frame.url === undefined) return undefined;
  const url = frame.url + (frame.urlFragment ?? "");
  return urlSchema.safeParse(url).success ? url : undefined;
}

function toFrameIdentity(frame: z.infer<typeof cdpFrameSchema>): FrameIdentity {
  return compact({ frameId: fitId(frame.id), loaderId: fitId(frame.loaderId), url: fullUrl(frame) });
}

/** Finds a frame by id, breadth first, walking at most `MAX_FRAMES` frames. */
function findFrame(root: unknown, frameId: string): z.infer<typeof cdpFrameSchema> | "unreadable" | undefined {
  const queue: unknown[] = [root];
  let found: z.infer<typeof cdpFrameSchema> | undefined;
  for (let index = 0; index < queue.length; index += 1) {
    const node = cdpFrameTreeNodeSchema.safeParse(queue[index]);
    if (!node.success) return "unreadable";
    if (node.data.frame.id === frameId) {
      if (found !== undefined) return "unreadable";
      found = node.data.frame;
    }
    const children = node.data.childFrames ?? [];
    if (queue.length + children.length > MAX_FRAMES) return "unreadable";
    queue.push(...children);
  }
  return found;
}

/**
 * Reads the document identity from a `Page.getFrameTree` reply. With
 * `frameId`, it also reads that frame's own ids. A frame that is not in the
 * tree, or a branch that cannot be read, leaves the frame's ids unread, so
 * `checkDocument` refuses it.
 */
export function readDocumentIdentity(frameTreeResult: unknown, frameId?: string): DocumentReadResult {
  const parsed = cdpFrameTreeResultSchema.safeParse(frameTreeResult);
  if (!parsed.success) {
    return { ok: false, refusal: refuse("document_unread", "The frame tree could not be read.") };
  }
  const main = toFrameIdentity(parsed.data.frameTree.frame);
  const identity: DocumentIdentity = {
    ...compact({ mainFrameId: main.frameId, loaderId: main.loaderId, url: main.url }),
  };
  if (frameId === undefined || frameId === main.frameId) return { ok: true, identity };
  const found = findFrame(parsed.data.frameTree, frameId);
  // A frame that was not found keeps only the requested id: its loader stays
  // unread, so the check refuses rather than guessing.
  const frame: FrameIdentity =
    found === undefined || found === "unreadable" ? compact({ frameId: fitId(frameId) }) : toFrameIdentity(found);
  return { ok: true, identity: { ...identity, frame } };
}

// ---------------------------------------------------------------------------
// 3. The check before input
// ---------------------------------------------------------------------------

function missing(identity: FrameIdentity): string | undefined {
  if (fitId(identity.frameId) === undefined) return "frame id";
  if (fitId(identity.loaderId) === undefined) return "loader id";
  if (!urlSchema.safeParse(identity.url).success) return "URL";
  return undefined;
}

function withoutFragment(url: string): string {
  const hash = url.indexOf("#");
  return hash === -1 ? url : url.slice(0, hash);
}

function urlChange(seen: string, live: string, frame: SameDocumentChange["frame"]): SameDocumentChange | undefined {
  if (seen === live) return undefined;
  return { frame, kind: withoutFragment(seen) === withoutFragment(live) ? "hash_change" : "history_push" };
}

function compareFrame(
  seen: FrameIdentity,
  live: FrameIdentity,
  label: "main frame" | "frame",
): DocumentRefusal | undefined {
  const seenGap = missing(seen);
  if (seenGap !== undefined) return refuse("document_unread", `The look did not record the ${label}'s ${seenGap}.`);
  const liveGap = missing(live);
  if (liveGap !== undefined) {
    return refuse("document_unread", `The live read did not return the ${label}'s ${liveGap}.`);
  }
  if (seen.frameId !== live.frameId) {
    return refuse("stale_document", `The ${label} is not the one the look saw.`);
  }
  if (seen.loaderId !== live.loaderId) {
    return refuse("stale_document", `The ${label} loaded a new document since the look.`);
  }
  return undefined;
}

/**
 * Compares the document a look saw with a live read taken just before input.
 * Any new loader, frame swap or unread id refuses with nothing sent. A URL
 * change that kept the loader id is allowed and reported in `changes`.
 */
export function checkDocument(seen: DocumentIdentity, live: DocumentIdentity): DocumentCheckResult {
  const seenMain: FrameIdentity = compact({ frameId: seen.mainFrameId, loaderId: seen.loaderId, url: seen.url });
  const liveMain: FrameIdentity = compact({ frameId: live.mainFrameId, loaderId: live.loaderId, url: live.url });
  const mainProblem = compareFrame(seenMain, liveMain, "main frame");
  if (mainProblem !== undefined) return mainProblem;

  const changes: SameDocumentChange[] = [];
  const mainChange = urlChange(seenMain.url as string, liveMain.url as string, "main");
  if (mainChange !== undefined) changes.push(mainChange);

  if (seen.frame === undefined) {
    if (live.frame !== undefined) {
      return refuse("stale_document", "The action was bound to the main frame, but the live read names a frame.");
    }
    return { decision: "allow", changes };
  }
  if (live.frame === undefined) {
    return refuse("document_unread", "The live read did not return the frame the action is bound to.");
  }
  const frameProblem = compareFrame(seen.frame, live.frame, "frame");
  if (frameProblem !== undefined) return frameProblem;
  const frameChange = urlChange(seen.frame.url as string, live.frame.url as string, "frame");
  if (frameChange !== undefined) changes.push(frameChange);
  return { decision: "allow", changes };
}
