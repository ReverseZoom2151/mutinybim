import {
  deltaDigest, hostedIds, quantityDeltaFromReads, readForQuantityDelta,
  type BimElement, type QuantityDeltaEvidence, type SavedVersion,
} from "@permitzip/bim-kernel";
import type { BranchRequest } from "../client";
import type { BranchServerMessage } from "../branches/protocol";
import { STATE_AT_MAX_IDS } from "../branches/limits";
import { QUANTITY_DELTA_MAX_CHANGED } from "./messages";

/**
 * The quantity change between two saved versions of one model (#2274): the
 * versions resolved through the same `version_list` read the Versions panel
 * uses, then lane B's sparse history reads (`changed_between`, `state_at`)
 * measured by the kernel. Never a full diff and never a price: the lines go
 * to the reader's own book (`cost.priceDelta`) when they want money.
 */

/** A saved version by its id, or by its exact name when that name is unique on the model. */
export interface SavedVersionDeltaSpec {
  readonly from: string;
  readonly to: string;
  /** Every measure, not only each class's primary one. */
  readonly all?: boolean;
  /** Group by this classification system's codes. */
  readonly system?: string;
}

export interface SavedVersionEnd {
  readonly versionId: string;
  readonly name: string;
  readonly revision: number;
}

export interface SavedVersionDelta {
  readonly modelId: string;
  readonly from: SavedVersionEnd;
  readonly to: SavedVersionEnd;
  /** Elements that changed between the two revisions. */
  readonly changedCount: number;
  /** One line per measure and group, with the elements that account for it. */
  readonly lines: readonly QuantityDeltaEvidence[];
  /** `sha256:<hex>` of the lines without their contributors (kernel `deltaDigest`), as a change order signs it. */
  readonly digest: string;
}

export type SavedVersionDeltaRead = SavedVersionDelta | { readonly refused: string };

/** What the read needs of a session: its branch and history requests, its model and the head it holds. */
export interface SavedVersionDeltaReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  /** The model this session is on and the head it holds now (for what a host holds in the head). */
  model(): { readonly modelId: string; readonly elements: Readonly<Record<string, BimElement>> };
}

export const SAVED_VERSION_DELTA_WORDS = {
  backwards: (from: string, to: string) => `"${from}" was saved after "${to}". Put the earlier version first: from "${to}" to "${from}".`,
  tooMany: (n: number) =>
    `${n.toLocaleString("en-US")} elements changed between those versions, more than one comparison reads (${QUANTITY_DELTA_MAX_CHANGED.toLocaleString("en-US")}). Pick two versions closer together.`,
  unnamed: (ref: string) => `There is no saved version "${ref}" on this model. Use a version id or exact name from the Versions panel.`,
  ambiguous: (ref: string, n: number) => `${n} saved versions are named "${ref}". Use the version id instead.`,
  otherModel: (ref: string) => `Saved version "${ref}" belongs to another model. Compare two versions of the model this script runs on.`,
  unsaved: (ref: string, head: number) => `Saved version "${ref}" names a revision this model doesn't have (it is at version ${head}).`,
} as const;

function pick(versions: readonly SavedVersion[], ref: string, modelId: string, head: number): SavedVersion | string {
  const byId = versions.filter((v) => v.versionId === ref);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === ref);
  const [version, ...others] = found;
  if (!version) return SAVED_VERSION_DELTA_WORDS.unnamed(ref);
  if (others.length > 0) return SAVED_VERSION_DELTA_WORDS.ambiguous(ref, found.length);
  if (version.modelId !== modelId) return SAVED_VERSION_DELTA_WORDS.otherModel(ref);
  if (!Number.isSafeInteger(version.revision) || version.revision < 0 || version.revision > head) return SAVED_VERSION_DELTA_WORDS.unsaved(ref, head);
  return version;
}

const refusedWords = (answer: BranchServerMessage, what: string): string =>
  answer.type === "request_refused" ? answer.reason : `The model server didn't return ${what}.`;

/** The quantity change between two saved versions, or the reason in words it can't be read. */
export async function readSavedVersionDelta(reader: SavedVersionDeltaReader, spec: SavedVersionDeltaSpec): Promise<SavedVersionDeltaRead> {
  const { modelId, elements } = reader.model();
  const listed = await reader.request({ type: "version_list" });
  if (listed.type !== "versions") return { refused: refusedWords(listed, "its saved versions") };
  const a = pick(listed.versions, spec.from, modelId, listed.head);
  if (typeof a === "string") return { refused: a };
  const b = pick(listed.versions, spec.to, modelId, listed.head);
  if (typeof b === "string") return { refused: b };
  if (a.revision > b.revision) return { refused: SAVED_VERSION_DELTA_WORDS.backwards(spec.from, spec.to) };
  const end = (v: SavedVersion): SavedVersionEnd => ({ versionId: v.versionId, name: v.name, revision: v.revision });
  if (a.revision === b.revision) return { modelId, from: end(a), to: end(b), changedCount: 0, lines: [], digest: deltaDigest([]) };

  const changedIn = async (from: number, to: number | "head"): Promise<readonly string[] | string> => {
    const answer = await reader.request({ type: "changed_between", from, to });
    return answer.type === "changed_between_result" ? answer.ids : refusedWords(answer, "what changed between those versions");
  };
  const changed = await changedIn(a.revision, b.revision);
  if (typeof changed === "string") return { refused: changed };
  if (changed.length > QUANTITY_DELTA_MAX_CHANGED) return { refused: SAVED_VERSION_DELTA_WORDS.tooMany(changed.length) };
  // Hosts read what they hold from the head this session has; anything changed since `to` is read at both ends too.
  const later = b.revision < listed.head ? await changedIn(b.revision, "head") : [];
  if (typeof later === "string") return { refused: later };

  const stateAt = async (revision: number, ids: readonly string[]): Promise<Readonly<Record<string, BimElement | null>>> => {
    const out: Record<string, BimElement | null> = {};
    for (let i = 0; i < ids.length; i += STATE_AT_MAX_IDS) {
      const answer = await reader.request({ type: "state_at", revision, ids: ids.slice(i, i + STATE_AT_MAX_IDS) });
      if (answer.type !== "state_at_result" || answer.revision !== revision) throw new Error(refusedWords(answer, `the model at version ${revision}`));
      Object.assign(out, answer.elements);
    }
    return out;
  };
  try {
    const reads = await readForQuantityDelta(changed, (side, ids) => stateAt(side === "from" ? a.revision : b.revision, ids), {
      hostedNow: (host) => hostedIds(elements, host),
      laterChanged: later,
    });
    const options = { ...(spec.all ? { all: true } : {}), ...(spec.system ? { system: spec.system } : {}) };
    const lines = quantityDeltaFromReads(reads, changed, { ...options, explain: true });
    return { modelId, from: end(a), to: end(b), changedCount: changed.length, lines, digest: deltaDigest(lines) };
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
}
