// SPDX-License-Identifier: Apache-2.0
/**
 * Where the latest changes landed, beside the design risk (#2282, with the
 * version change of #2274).
 *
 * Save a version named "Issue 1" in the Versions panel, make the revision,
 * then save "Issue 2". This script reads what changed between them with
 * `cost.versionDelta` and passes it to `checks.riskReport` as `changes`: each
 * changed element is counted once in the room it stands in, else on its
 * level, beside the open clashes and questions there. No score: a room that
 * took changes and holds findings is the reader's first look.
 *
 * It draws its own sample: three 20 x 20 ft rooms on a level of their own,
 * duct crossings and open questions. When the host reads no saved versions
 * (a model server without them, or `npm run example`), it says why and uses
 * the sample's own revision instead: the plant room's second crossing, the
 * crossing above the rooms and the office. The plan boxes each room that took
 * a change with a heavy dashed line, so the sheet prints black on white.
 * With saved versions read, the report covers every level: the changes are
 * the model's, and only the sample's rooms are boxed.
 *
 * Run locally with `npm run example -- design-risk-changes`.
 */
import { building, checks, cost, defineScript, documents, drafting, routes, units, type RiskBucket, type RiskReportSpec } from "@permitzip/bim-script";

const { ft, mm } = units;
const X0 = 1000;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(y) });
const square = (x: number, y: number) => [at(x, y), at(x + 20, y), at(x + 20, y + 20), at(x, y + 20)];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room", "space", "question", "run_segment", "run_fitting", "mep_system"], versionDelta: { from: "Issue 1", to: "Issue 2" } },
  parameters: {},
  run(ctx) {
    ctx.label("Show where the latest changes landed, beside clashes and open questions");
    ctx.note({ publicNote: "Counted the latest changes by room beside the open clashes and questions there, and boxed the rooms that changed on a plan." });
    // A level of its own, so the report reads only this sample on a model that has others.
    const level = building.level(ctx, { id: "risk-changes-level", name: "Risk changes level", elevation: ft(420) });
    const rooms = {
      plant: building.room(ctx, { level, number: "C-1", name: "Plant", outline: square(0, 0) }),
      store: building.room(ctx, { level, number: "C-2", name: "Store", outline: square(20, 0) }),
      office: building.room(ctx, { level, number: "C-3", name: "Office", outline: square(40, 0) }),
    };
    const size = routes.rect(units.in(20), units.in(12));
    const cross = (tag: string, x: number, y: number) => {
      const supply = routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-changes-supply-${tag}`, kind: "supply_air", name: `Supply ${tag}` }, height: ft(9), points: [at(x - 4, y), at(x + 4, y)] });
      const ret = routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-changes-return-${tag}`, kind: "return_air", name: `Return ${tag}` }, height: ft(9), points: [at(x, y - 4), at(x, y + 4)] });
      return [supply.segment(1), ret.segment(1)];
    };
    const [plantDuct] = cross("a", 6, 6);
    const revision = [...cross("b", 14, 14), ...cross("c", 30, 32), rooms.office];
    documents.addQuestion(ctx, { text: "Can the supply duct drop 6 in. in the plant room?", askOf: "Mechanical", elementIds: plantDuct ? [plantDuct] : [] });
    // A question's pin is plain millimetres.
    documents.addQuestion(ctx, { text: "Is the store ceiling at 9 ft?", askOf: "Architect", point: { levelId: level, position: { x: (X0 + 30) * 304.8, y: 10 * 304.8 } } });

    // What changed between the saved versions, else this sample's own revision.
    let changes: RiskReportSpec["changes"];
    let fromVersions = true;
    try {
      changes = cost.versionDelta(ctx, { from: "Issue 1", to: "Issue 2" });
    } catch (err) {
      ctx.report("Saved versions", { read: false, reason: err instanceof Error ? err.message : String(err) });
      changes = { label: "This sample's revision", elementIds: revision };
      fromVersions = false;
    }
    // Saved versions cover the whole model; the sample's own revision only its level.
    const risk = checks.riskReport(ctx, { ...(fromVersions ? {} : { levels: [level] }), clashes: { types: ["hard"] }, changes });
    ctx.report("Findings and changes by room", {
      changes: risk.changes,
      buckets: risk.buckets.map((b) => ({ where: b.roomNumber ? `${b.roomNumber} ${b.roomName}` : `${b.levelName} (no room)`, findings: b.total, changed: b.changed ?? 0, changedIds: b.changedIds ?? [] })),
    });

    // Plan and sheet: a heavy dashed box round each room that took a change.
    const plan = documents.planView(ctx, { level, name: "Risk changes level - where changes landed", scale: 96, crop: { from: at(-4, -4), to: at(64, 40) } });
    const outlines: Record<string, ReturnType<typeof square>> = { [rooms.plant]: square(0, 0), [rooms.store]: square(20, 0), [rooms.office]: square(40, 0) };
    const boxed: string[] = [];
    for (const b of risk.buckets) {
      const outline = b.roomId ? outlines[b.roomId] : undefined;
      if (!outline || !b.changed) continue;
      const [lo, , hi] = outline;
      if (lo && hi) drafting.rect(ctx, { view: plan, corner: lo, opposite: hi, pattern: "dashed", weight: "heavy" });
      boxed.push(b.roomNumber ?? b.roomId ?? b.key);
    }
    ctx.report("Rooms boxed as changed", boxed);

    const sheet = documents.sheet(ctx, { number: "G-998", name: "DESIGN RISK AND WHERE CHANGES LANDED (SAMPLE)", discipline: "general" });
    documents.place(ctx, sheet, plan, { x: mm(200), y: mm(130) });
    const row = (b: RiskBucket) => `${b.roomNumber ? `${b.roomNumber} ${b.roomName}` : `${b.levelName} (no room)`}: ${b.total} findings, ${b.changed ?? 0} changed`;
    drafting.note(ctx, {
      view: sheet, at: { x: mm(30), y: mm(220) }, width: mm(300),
      text: [`FINDINGS AND CHANGES BY ROOM (${(risk.changes?.label ?? "").toUpperCase()}), MOST FINDINGS FIRST`, ...risk.buckets.map(row), "Heavy dashed box: a room that took a change. Counts side by side, not a score."].join("\n"),
    });
  },
});
