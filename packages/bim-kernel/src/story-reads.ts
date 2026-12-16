import { nextStoryLevel } from "./routing/levels-across";
import { elementsOfKind } from "./store";
import type { ModelState } from "./types";

/** Inserting a storey can change a lookup without editing either level it originally read. */
export interface StoryRead {
  readonly inferred: boolean;
  readonly baseId: string;
  readonly topId: string;
  readonly riseMm: number;
}

// Element versions are nonnegative. Keep the wire map of string to number,
// reserving a negative version for a query result, distinct from any real id.
export const QUERY_READ = -1;
export function storyReadKey(elevationMm: number, topId: string | null): string {
  return JSON.stringify(["nextStory", elevationMm, topId]);
}

/** A batch may have created either floor itself. Compare lookups against
 * the levels at the start of the batch, keeping the actual resolved rise
 * separately for the preview. A malformed query always fails validation. */
export function storyReadOn(model: ModelState, key: string): string | null {
  let row: unknown;
  try {
    row = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(row) || row.length !== 3 || row[0] !== "nextStory" || !Number.isFinite(row[1])) return null;
  const top = nextStoryLevel(elementsOfKind(model.elements, "level"), row[1]);
  return storyReadKey(row[1], top?.id ?? null);
}
