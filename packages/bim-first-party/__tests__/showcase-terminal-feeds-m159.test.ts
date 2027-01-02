// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { sheetProof, withUpgradePolicy, type PartInstance } from "@permitzip/bim-kernel";
import { defineScript, mechanical, routes, runScript, sliceModel, units, type TerminalFeedsProposal } from "@permitzip/bim-script";
import type { Measure } from "@permitzip/bim-units";
import { copyOfShowcase } from "../src/seed/showcase-copy";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
import {
  TERMINAL_FEEDS, TERMINAL_FEEDS_ASK, TERMINAL_FEEDS_DIFFUSERS, TERMINAL_FEEDS_NOTE, TERMINAL_FEEDS_ROWS, TERMINAL_FEEDS_SHEET,
  TERMINAL_FEEDS_TABLE, TERMINAL_FEEDS_TOTALS,
} from "../src/seed/showcase-terminal-feeds";

describe("Showcase M-159 terminal feeds proposed", () => {
  const model = copyOfShowcase();
  const ftText = (m: Measure) => units.in_(m, "ft").toFixed(1);
  const box = (feed: string) => `VAV-${TERMINAL_FEEDS.indexOf(feed as (typeof TERMINAL_FEEDS)[number]) + 1}`;

  it("prints what the kit proposes, beside nearest-first, and connects the diffusers that way", async () => {
    let found: TerminalFeedsProposal | undefined;
    let reached: readonly (readonly string[])[] = [];
    const script = defineScript({
      kind: "route", reads: { all: true }, parameters: {},
      run(ctx) {
        found = mechanical.proposeTerminalFeeds(ctx, {
          terminals: [...TERMINAL_FEEDS_DIFFUSERS], feeds: [...TERMINAL_FEEDS], capacity: TERMINAL_FEEDS_ASK.capacity, cost: TERMINAL_FEEDS_ASK.cost,
        });
        reached = TERMINAL_FEEDS.map((feed) => routes.reachableFrom(ctx, { seeds: [feed] }).reachable.filter((id) => (TERMINAL_FEEDS_DIFFUSERS as readonly string[]).includes(id)));
        ctx.report("found", found.message);
      },
    });
    await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [], {}), values: {}, scriptHash: "m159" }));
    if (!found) throw new Error("no answer");
    const mark = (id: string) => (model.elements[id] as PartInstance | undefined)?.mark;
    expect(found.pairs.map((p) => ({ mark: mark(p.terminal), feed: box(p.feed), ft: ftText(p.distance) })))
      .toEqual(TERMINAL_FEEDS_ROWS.map(({ mark: m, feed, ft }) => ({ mark: m, feed, ft })));
    expect(found.nearestFirst.pairs.map((p) => ({ mark: mark(p.terminal), nearest: box(p.feed), nearestFt: ftText(p.distance) })))
      .toEqual(TERMINAL_FEEDS_ROWS.map(({ mark: m, nearest, nearestFt }) => ({ mark: m, nearest, nearestFt })));
    expect({ proposed: ftText(found.total), nearestFirst: ftText(found.nearestFirst.total) }).toEqual(TERMINAL_FEEDS_TOTALS);
    expect(found.unassigned).toEqual([]);
    expect(found.pairs.every((p) => p.connected)).toBe(true);

    // Each run reaches the diffusers the proposal gave it, and no others.
    expect(reached.map((ids) => [...ids].sort())).toEqual(TERMINAL_FEEDS.map((feed) => found?.feeds.find((f) => f.feed === feed)?.terminals.slice().sort()));
    for (const id of [...TERMINAL_FEEDS, ...TERMINAL_FEEDS_DIFFUSERS]) expect(isShowcaseStudyGroup(model.elements[id]?.groupId)).toBe(true);
    const table = JSON.stringify(model.elements[TERMINAL_FEEDS_TABLE]);
    expect(table).toContain(`Total | | ${TERMINAL_FEEDS_TOTALS.proposed} | | ${TERMINAL_FEEDS_TOTALS.nearestFirst}`);
  }, 180_000);

  it("says what wasn't checked, and overlaps nothing", () => {
    const note = JSON.stringify(model.elements[TERMINAL_FEEDS_NOTE]);
    expect(note).toContain("A PROPOSAL ONLY");
    expect(note).toContain("CODE RULES ARE NOT CHECKED");
    expect(sheetProof(model, TERMINAL_FEEDS_SHEET).findings).toEqual([]);
  });
});
