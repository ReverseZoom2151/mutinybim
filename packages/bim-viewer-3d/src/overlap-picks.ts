/** Exact plan ray hits already filtered for clipping and selection eligibility. */
export interface RankedPick {
  readonly elementId: string;
  readonly distance: number;
}

/** Shared order for an exact native click and the plan overlap stack. */
export function compareNativePicks(a: RankedPick, b: RankedPick): number {
  return a.distance - b.distance || (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
}

/**
 * Keep each authored element once, at its nearest hit. Tied geometry keeps
 * the same order after a render regardless of mesh or instance order.
 */
export function uniquePlanPicks<P extends RankedPick>(hits: Iterable<P>): P[] {
  const nearest = new Map<string, P>();
  for (const hit of hits) {
    const before = nearest.get(hit.elementId);
    if (!before || hit.distance < before.distance) nearest.set(hit.elementId, hit);
  }
  return [...nearest.values()].sort(compareNativePicks);
}
