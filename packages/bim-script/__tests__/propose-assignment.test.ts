// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import type { Measure } from "@permitzip/bim-units";
import { defineScript, equipment, mechanical, routes, runScript, sliceModel, units, type ScriptContext, type TerminalFeedsProposal } from "../src";

installFirstPartyAddOns();

const ft = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const inFt = (m: Measure | null | undefined) => (m ? Math.round(units.in_(m, "ft") * 1000) / 1000 : NaN);

describe("routes.proposeAssignment", () => {
  // Two sources 30 ft apart with room for two each; two targets near the middle, two behind the first.
  const sources = [{ id: "c1", at: ft(0, 0) }, { id: "c2", at: ft(30, 0) }];
  const targets = [{ id: "a", at: ft(14, 0) }, { id: "b", at: ft(13, 0) }, { id: "c", at: ft(-4, 0) }, { id: "d", at: ft(-6, 0) }];

  it("beats nearest-first on a crafted case and says so", () => {
    const found = routes.proposeAssignment(sources, targets, { cost: "rectilinear", capacity: 2 });
    expect(found.pairs.map((p) => [p.target, p.source, inFt(p.length)])).toEqual([["a", "c2", 16], ["b", "c2", 17], ["c", "c1", 4], ["d", "c1", 6]]);
    expect(found.bySource).toEqual([{ source: "c1", targets: ["c", "d"] }, { source: "c2", targets: ["a", "b"] }]);
    expect(inFt(found.totalLength)).toBe(43);
    expect(found.nearestFirst.assigned).toBe(4);
    expect(inFt(found.nearestFirst.totalLength)).toBe(97);
    expect(found.unassigned).toEqual([]);
    expect(found.message).toContain("Nearest-first would serve 4");
    expect(found.message).toContain("nothing is drawn");
  });

  it("is one-to-one by default and names why a target is left out", () => {
    const found = routes.proposeAssignment(sources, targets, { cost: "rectilinear" });
    expect(found.pairs).toHaveLength(2);
    expect(found.unassigned.map((u) => u.reason)).toEqual(["capacity", "capacity"]);
    const reach = routes.proposeAssignment(sources, [...targets, { id: "far", at: ft(100, 0) }], { capacity: 3, maxDistance: units.ft(20) });
    expect(reach.unassigned).toEqual([{ target: "far", reason: "over_max_distance", message: "far: no source within maxDistance may serve it." }]);
    const banned = routes.proposeAssignment(sources.slice(0, 1), targets.slice(0, 1), { forbid: [{ source: "c1", target: "a" }] });
    expect(banned.unassigned.map((u) => u.reason)).toEqual(["forbidden"]);
    expect(banned.pairs).toEqual([]);
  });

  it("takes a per-source capacity and a cost matrix with forbidden pairs", () => {
    const found = routes.proposeAssignment(
      [{ id: "p1", capacity: 2 }, { id: "p2" }],
      [{ id: "x" }, { id: "y" }, { id: "z" }],
      { cost: { matrix: [[1, 1, null], [5, 5, 2]] } },
    );
    expect(found.bySource).toEqual([{ source: "p1", targets: ["x", "y"] }, { source: "p2", targets: ["z"] }]);
    expect(found).toMatchObject({ totalCost: 4, totalLength: null });
    expect(found.pairs[0]).toEqual({ source: "p1", target: "x", cost: 1, length: null });
  });

  it("accounts for every requested target when no sources are available", () => {
    const empty = routes.proposeAssignment([], [{ id: "T" }], { cost: { matrix: [] } });
    expect(empty.pairs).toEqual([]);
    expect(empty.unassigned).toEqual([{ target: "T", reason: "capacity", message: "T: no sources were supplied." }]);
  });

  it("refuses unclear input in words", () => {
    expect(() => routes.proposeAssignment(sources, [{ id: "a" }])).toThrow("target a needs `at` for a distance cost");
    expect(() => routes.proposeAssignment([{ id: "s" }], [{ id: "t" }], { cost: { matrix: [[1]] }, maxDistance: units.ft(1) })).toThrow("maxDistance applies to a distance cost");
    expect(() => routes.proposeAssignment([{ id: "s" }], [{ id: "t" }], { cost: { matrix: [[-1]] } })).toThrow("matrix[0][0] is -1");
    expect(() => routes.proposeAssignment([{ id: "s" }, { id: "s" }], [{ id: "t" }], { cost: { matrix: [[1], [1]] } })).toThrow("source s is given twice");
    expect(() => routes.proposeAssignment(sources, targets, { capacity: 1.5 })).toThrow("Give a whole number");
    expect(() => routes.proposeAssignment(sources, targets, { forbid: [{ source: "nope", target: "a" }] })).toThrow("names source nope");
    expect(() => routes.proposeAssignment(sources, targets, { costs: "euclidean" } as never)).toThrow(/costs/);
  });
});

describe("mechanical.proposeTerminalFeeds", () => {
  const empty: ModelState = { modelId: "terminal-feeds", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const model = withUpgradePolicy(() => true, () => {
    const levels: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command,
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 } as Command,
    ];
    return levels.reduce((m, c) => {
      const r = executeCommand(m, c);
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, empty);
  });

  async function run(body: (ctx: ScriptContext) => void) {
    const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
    return withUpgradePolicy((f) => SERVER_FEATURES.includes(f), () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}), values: {}, scriptHash: "feeds" }));
  }
  const layout = (ctx: ScriptContext) => {
    const trunk = (n: number, x: number) => routes.along(ctx, {
      id: `vav-${n}`, level: "L1", domain: "duct", size: routes.rect(units.in(12), units.in(10)), height: units.ft(10.5),
      system: { id: `sa-${n}`, kind: "supply_air", name: `VAV-${n} supply` }, points: [ft(x, 0), ft(x, 20)],
    }).segment(1);
    const feeds = [trunk(1, 0), trunk(2, 30)];
    const terminals = [14, 13, -4, -6].map((x, i) => equipment.place(ctx, { level: "L1", type: "builtin:supply-diffuser-24@1", at: ft(x, i % 2 ? 14 : 6), height: units.ft(9), mark: `SD-${i + 1}` }).id);
    return { feeds, terminals };
  };

  it("proposes the least total, gives connectDiffusers specs, and applies through them", async () => {
    let first: TerminalFeedsProposal | undefined;
    let after: TerminalFeedsProposal | undefined;
    let ids: { feeds: string[]; terminals: string[] } | undefined;
    const out = await run((ctx) => {
      ids = layout(ctx);
      const spec = { terminals: ids.terminals.map((id, i) => ({ id, cfm: 100 + 10 * i })), feeds: ids.feeds, capacity: 2 };
      first = mechanical.proposeTerminalFeeds(ctx, spec);
      for (const s of first.apply) mechanical.connectDiffusers(ctx, s);
      after = mechanical.proposeTerminalFeeds(ctx, spec);
    });
    expect(out.kind).toBe("edits");
    if (!first || !after || !ids) throw new Error("no answer");
    const [f1, f2] = ids.feeds as [string, string];
    const [t1, t2, t3, t4] = ids.terminals as [string, string, string, string];
    expect(first.pairs.map((p) => [p.terminal, p.feed, inFt(p.distance), p.connected])).toEqual([[t1, f2, 16, false], [t2, f2, 17, false], [t3, f1, 4, false], [t4, f1, 6, false]]);
    expect(inFt(first.total)).toBe(43);
    expect(inFt(first.nearestFirst.total)).toBe(97);
    expect(first.feeds).toEqual([{ feed: f1, terminals: [t3, t4], cfm: 250 }, { feed: f2, terminals: [t1, t2], cfm: 210 }]);
    expect(first.apply).toEqual([
      { into: f1, from: [{ elementId: t3, cfm: 120 }, { elementId: t4, cfm: 130 }] },
      { into: f2, from: [{ elementId: t1, cfm: 100 }, { elementId: t2, cfm: 110 }] },
    ]);
    // The same question after connecting: the same answer, every terminal marked connected.
    expect(after.apply).toEqual([]);
    expect(after.pairs.map((p) => [p.terminal, p.feed, p.connected])).toEqual([[t1, f2, true], [t2, f2, true], [t3, f1, true], [t4, f1, true]]);
  }, 120_000);

  it("reserves existing links and excludes a nearer incompatible system from the proposal", async () => {
    await run((ctx) => {
      const { terminals, feeds } = layout(ctx);
      const nearerReturn = routes.along(ctx, {
        id: "return", level: "L1", domain: "duct", size: routes.rect(units.in(12), units.in(10)), height: units.ft(13),
        system: { id: "ra", kind: "return_air", name: "Return" }, points: [ft(15, 0), ft(15, 20)],
      }).segment(1);
      const one = terminals[0]!;
      const first = mechanical.proposeTerminalFeeds(ctx, { terminals: [one], feeds: [nearerReturn, feeds[0]!] });
      expect(first.apply.map((a) => a.into)).toEqual([feeds[0]]);
      expect(mechanical.proposeTerminalFeeds(ctx, { terminals: [one], feeds: [nearerReturn] }).unassigned[0]?.reason).toBe("incompatible");
      mechanical.connectDiffusers(ctx, { from: [one], into: feeds[1]! });
      const answer = mechanical.proposeTerminalFeeds(ctx, { terminals: [one, terminals[1]!], feeds, capacity: 1 });
      expect(answer.pairs[0]).toMatchObject({ feed: feeds[1], connected: true, terminal: one });
      expect(answer.apply).toEqual([{ into: feeds[0], from: [{ elementId: terminals[1] }] }]);
      const outside = mechanical.proposeTerminalFeeds(ctx, { terminals: [one], feeds: [feeds[0]!] });
      expect(outside.unassigned[0]?.reason).toBe("already_connected");
      expect(outside.apply).toEqual([]);
    });
  }, 120_000);

  it("splits a large assignment into connection-sized batches without losing a terminal", async () => {
    await run((ctx) => {
      const { feeds } = layout(ctx);
      const terminals = Array.from({ length: 201 }, (_, i) => equipment.place(ctx, {
        level: "L1", type: "builtin:supply-diffuser-24@1", at: ft(-10, i * 3), height: units.ft(9), mark: `LONG-${i}`,
      }).id);
      const answer = mechanical.proposeTerminalFeeds(ctx, { terminals, feeds: [feeds[0]!] });
      expect(answer.apply.map((a) => a.from.length)).toEqual([200, 1]);
      expect(answer.apply.flatMap((a) => a.from.map((t) => t.elementId))).toEqual(terminals);
    });
  }, 120_000);

  it("never proposes a feed on another level or past maxDistance, and says so", async () => {
    let found: TerminalFeedsProposal | undefined;
    await run((ctx) => {
      const { feeds, terminals } = layout(ctx);
      const upstairs = equipment.place(ctx, { level: "L2", type: "builtin:supply-diffuser-24@1", at: ft(2, 10), height: units.ft(9), mark: "SD-9" }).id;
      found = mechanical.proposeTerminalFeeds(ctx, { terminals: [...terminals, upstairs], feeds, maxDistance: units.ft(5), cost: "euclidean" });
    });
    if (!found) throw new Error("no answer");
    expect(found.pairs.map((p) => inFt(p.distance))).toEqual([4]);
    expect(found.unassigned.map((u) => u.reason)).toEqual(["over_max_distance", "over_max_distance", "over_max_distance", "other_level"]);
    expect(found.unassigned[3]?.message).toContain("no source is on its level");
  }, 120_000);

  it("refuses a feed that isn't a duct segment", async () => {
    await expect(run((ctx) => {
      const { terminals } = layout(ctx);
      mechanical.proposeTerminalFeeds(ctx, { terminals, feeds: [terminals[0] as string] });
    })).rejects.toThrow("is not a run segment");
  }, 120_000);
});
