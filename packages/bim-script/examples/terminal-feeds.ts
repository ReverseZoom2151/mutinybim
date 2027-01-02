// SPDX-License-Identifier: Apache-2.0
/**
 * Which supply run should each diffuser branch from?
 *
 * Draws the runs leaving two VAV boxes and four supply diffusers, then asks
 * mechanical.proposeTerminalFeeds for the pairing of least total distance
 * with two diffusers per box. Nearest-first puts SD-1 and SD-2 on VAV-1,
 * which then has no room for SD-3 and SD-4 and sends them the long way to
 * VAV-2. The proposal sends SD-1 and SD-2 to VAV-2 instead. Both totals are
 * reported. The runs and diffusers are staged in either mode. Set apply to
 * also connect the diffusers as proposed, through mechanical.connectDiffusers.
 */
import { building, defineScript, equipment, mechanical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Propose which VAV box run each of four diffusers branches from, at least total distance." },
  reads: { all: true },
  parameters: {
    apply: { type: "boolean", label: "Connect the diffusers as proposed", default: false },
  },
  run(ctx, { apply }) {
    if (ctx.model.find("example-feeds-vav-1-s1")) throw new Error("This model already has the example's runs. Use a fresh model.");
    const at = (x: number, y: number) => ({ x: units.ft(-300 + x), y: units.ft(-300 + y) });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const run = (n: number, x: number) => routes.along(ctx, {
      id: `example-feeds-vav-${n}`, level, domain: "duct", size: routes.rect(units.in(12), units.in(10)), height: units.ft(10.5),
      system: { id: `example-feeds-sa-${n}`, kind: "supply_air", name: `VAV-${n} supply` },
      points: [at(x, 0), at(x, 20)],
    });
    const feeds = [run(1, 0).segment(1), run(2, 30).segment(1)];
    // Apart along the runs, so each diffuser has its own branch point.
    const terminals = [14, 13, -4, -6].map((x, i) => equipment.place(ctx, {
      level, type: "builtin:supply-diffuser-24@1", at: at(x, i % 2 ? 14 : 6), height: units.ft(9), mark: `SD-${i + 1}`,
    }));

    const proposal = mechanical.proposeTerminalFeeds(ctx, {
      terminals: terminals.map((t) => ({ id: t.id, cfm: 150 })),
      feeds,
      capacity: 2, // Two diffusers per box here: the project's own limit goes here.
      cost: "rectilinear",
      maxDistance: units.ft(40),
    });
    const ft = (m: Parameters<typeof units.in_>[0]) => Math.round(units.in_(m, "ft") * 10) / 10;
    ctx.report("Terminal feeds", {
      message: proposal.message,
      pairs: proposal.pairs.map((p) => ({ terminal: p.terminal, feed: p.feed, distanceFt: ft(p.distance) })),
      totalFt: ft(proposal.total),
      nearestFirstFt: ft(proposal.nearestFirst.total),
      feeds: proposal.feeds,
      unassigned: proposal.unassigned,
    });

    if (!apply) return;
    for (const spec of proposal.apply) mechanical.connectDiffusers(ctx, spec);
  },
});
