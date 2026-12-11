/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * The search behind bisect.mts, kept apart so it can be tested without building anything. Given the commits from a
 * good one to a bad one (oldest first) and a probe that rebuilds the chain on one commit, find the first commit whose
 * counts differ from the good commit's, probing as few commits as a binary search needs.
 */

/** What one rebuild of the chain gave: the counts the bisect compares. */
export interface ChainCounts {
  readonly elements: number;
  /** Elements that differ from the public export with no listed reason, plus exported elements not built. */
  readonly unexplained: number;
}

export type Probe = (commit: string) => Promise<ChainCounts>;

export interface BisectResult {
  readonly good: ChainCounts;
  readonly bad: ChainCounts;
  /** The first commit whose counts differ from the good commit's; null when the bad commit's counts don't differ. */
  readonly first: string | null;
  /** The counts on that first commit. */
  readonly firstCounts: ChainCounts | null;
  /** The commit just before it (the good commit itself when the first change is the first commit after it). */
  readonly before: string | null;
  /** Every commit probed, in the order probed, with its counts. */
  readonly probed: readonly { readonly commit: string; readonly counts: ChainCounts }[];
}

export const sameCounts = (a: ChainCounts, b: ChainCounts): boolean => a.elements === b.elements && a.unexplained === b.unexplained;

/**
 * `commits` runs from the good commit (index 0) to the bad commit (last), oldest first. The search assumes the counts
 * change once between them; when a later commit changes them again (or back), the commit it names is still a commit
 * where they differ from the good commit's while the one before it doesn't, so it is a real change, though maybe
 * not the only one. Probe the range again from that commit to find the next.
 */
export async function bisectChain(commits: readonly string[], probe: Probe): Promise<BisectResult> {
  if (commits.length < 2) throw new Error("bisect needs a good commit and a later bad commit");
  const probed: { commit: string; counts: ChainCounts }[] = [];
  const seen = new Map<number, ChainCounts>();
  const at = async (i: number): Promise<ChainCounts> => {
    const known = seen.get(i);
    if (known) return known;
    const counts = await probe(commits[i]!);
    seen.set(i, counts);
    probed.push({ commit: commits[i]!, counts });
    return counts;
  };
  const good = await at(0);
  const last = commits.length - 1;
  const bad = await at(last);
  if (sameCounts(good, bad)) return { good, bad, first: null, firstCounts: null, before: null, probed };
  // Invariant: commits[lo] has the good counts, commits[hi] doesn't.
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sameCounts(await at(mid), good)) lo = mid;
    else hi = mid;
  }
  return { good, bad, first: commits[hi]!, firstCounts: seen.get(hi)!, before: commits[lo]!, probed };
}

/** One line per count that moved: "elements 6,413 -> 6,408 (-5)". */
export function countChanges(from: ChainCounts, to: ChainCounts): string[] {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const out: string[] = [];
  for (const k of ["elements", "unexplained"] as const) {
    if (from[k] === to[k]) continue;
    const d = to[k] - from[k];
    out.push(`${k} ${fmt(from[k])} -> ${fmt(to[k])} (${d > 0 ? "+" : ""}${fmt(d)})`);
  }
  return out;
}
