// SPDX-License-Identifier: Apache-2.0
/**
 * Check a received survey control list against the site's saved benchmarks
 * (sheet C-134 on the Showcase), then stage the new point as a benchmark.
 *
 * A made-up owner sends four control points and says they are in EPSG:2283,
 * NAD83, NAVD88, US survey feet. BM-2 agrees with the saved monument, BM-3 is
 * 30 mm east of it, CP-10 is new, and BM-4 came in international feet, so it
 * is not compared: nothing is converted and no transform is fitted. CP-10 is
 * staged as a site benchmark, keeping the site's frame and other benchmarks,
 * and saved only when the person applies the run.
 *
 * On a model with no saved site frame (a new model), the script first saves
 * the same made-up frame and benchmarks the Showcase has.
 * Run: npm run example -- survey-control
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const ftUS = units.ftUS;
const CSV = [
  "id,easting,northing,elevation,unit",
  "BM-2,10.003,89.998,101.252,",
  "BM-3,240.0984,95.000,100.800,",
  "CP-10,130.000,-30.000,100.150,",
  "BM-4,240.000,-25.000,99.600,ft",
].join("\n");

export default defineScript({
  kind: "layout",
  reads: { kinds: ["site"] },
  parameters: {},
  notes: { publicNote: "Checked a received survey control list against the site's saved benchmarks and added its one new point as a site benchmark." },
  run(ctx) {
    if (!building.siteCrs(ctx)?.crsCode) {
      const bm = (id: string, e: number, n: number, z: number) => ({ id, name: id, easting: ftUS(e), northing: ftUS(n), elevation: ftUS(z), description: "Synthetic horizontal control (NAD83 / NAVD88)" });
      building.setSiteCrs(ctx, {
        crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS",
        benchmarks: [bm("BM-2", 10, 90, 101.25), bm("BM-3", 240, 95, 100.8), bm("BM-4", 240, -25, 99.6)],
      });
    }
    const review = building.reviewSurveyControl(ctx, {
      source: { id: "owner-control", revision: "02" },
      crs: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", units: "ftUS",
      csv: CSV,
      tolerance: { horizontal: units.mm(10), vertical: units.mm(5) },
    });
    ctx.report("Survey control review", {
      counts: review.counts, notInList: review.notInList,
      points: review.points.map((p) => ({ id: p.id, status: p.status, benchmarkId: p.benchmarkId, deltaMm: p.deltaMm, reason: p.reason })),
    });
    const added = review.points.filter((p) => p.status === "new_point").map((p) => building.addSurveyBenchmark(ctx, p));
    ctx.label(`Survey control: ${review.counts.matches} match, ${review.counts.differs} differ, ${review.counts.not_comparable} not comparable; staged ${added.join(", ") || "nothing"}`);
  },
});
