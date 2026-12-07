/**
 * Step a small model through its construction schedule. Two dated stages build
 * the south wall and then the north wall; the report lists, for each planned
 * date, which stages are not started, in progress or due by then.
 * Planned dates only: no stage reports site progress. The editor plays the same
 * dates in 3D (Manage, then Play 4D schedule).
 */
import { building, defineScript, schedule, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Add two dated construction stages and step through their dates");
    ctx.note({ publicNote: "Add two sample walls in two dated construction stages and report what the schedule plans on each date. No site progress is recorded." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = (id: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) =>
      building.wall(ctx, { id, level, from, to, thickness: units.mm(200), height: units.mm(3000) });
    const south = wall("playback-south", at(0, 0), at(8000, 0));
    const north = wall("playback-north", at(0, 6000), at(8000, 6000));
    const shell = schedule.addStage(ctx, { id: "playback-shell", name: "Shell walls", plannedStart: "2027-03-01", plannedFinish: "2027-04-15", elementIds: [south] });
    schedule.addStage(ctx, { id: "playback-enclosure", name: "Enclosure walls", plannedStart: "2027-04-15", plannedFinish: "2027-06-01",
      dependencies: [{ predecessorId: shell, type: "FS" }], elementIds: [north] });
    const frames = schedule.plannedDates(ctx).map((date) => {
      const progress = schedule.plannedProgressAt(ctx, date);
      return { date, stages: progress.stages.map((s) => `${s.name}: ${s.state}`), hidden: progress.elementIds["not-started"].length };
    });
    ctx.report("Planned 4D frames", frames);
  },
});
