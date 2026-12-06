// SPDX-License-Identifier: Apache-2.0
import { drawProfileView, profileLayoutMetrics, sceneToSvg, type Primitive, type ProfileSeries, type ProfileViewSpec } from "@permitzip/bim-kernel";
import type { ExportTargetDef } from "@permitzip/bim-kernel/formats";
import { GRADING_SURFACE_KIND } from "./surfaces";
import { utilityGroundProfile } from "./utility-ground-profile";

type PlotPoint = ProfileSeries["points"][number];
const WIDTH_MM = 230;
const HEIGHT_MM = 153;
const TOP_MM = 25;
const FRAME_HEIGHT_MM = 103;

const short = (id: string) => id.length > 78 ? `${id.slice(0, 77)}…` : id;

export const UTILITY_GROUND_PROFILE_SVG: ExportTargetDef = {
  id: "civil.utility_ground_profile_svg",
  label: "Sampled utility ground profile (SVG)",
  extension: ".svg",
  mediaType: "image/svg+xml",
  scopes: ["elements"],
  savedRevisionOnly: true,
  write({ model, scope, options, fileName }) {
    if (scope.kind !== "elements" || scope.ids.length !== 2 || scope.ids[0] === scope.ids[1]) {
      throw new Error("Choose exactly one native terrain surface and one native pipe segment for the profile plot.");
    }
    const records = scope.ids.map((id) => Object.hasOwn(model.elements, id) ? model.elements[id] : undefined);
    const surface = records.find((r) => String(r?.kind) === GRADING_SURFACE_KIND);
    const pipe = records.find((r) => r?.kind === "run_segment" && r.domain === "pipe");
    if (!surface || !pipe || pipe.kind !== "run_segment") throw new Error("The selected records are not a native terrain surface and native pipe.");
    const length = Math.hypot(pipe.end.x - pipe.start.x, pipe.end.y - pipe.start.y);
    const spacingMm = options?.sampleSpacingMm ?? Math.max(1000, Math.ceil(length / 64));
    const verticalUncertaintyMm = options?.verticalUncertaintyMm;
    if (typeof spacingMm !== "number" || !Number.isFinite(spacingMm) || spacingMm < 50 || spacingMm > 100_000 || length / spacingMm > 64) {
      throw new Error("Use a spacing between 50 and 100,000 mm and at most 65 plot stations. For a longer run, select a shorter pipe segment.");
    }
    const profile = utilityGroundProfile(model, { surfaceId: surface.id, segmentIds: [pipe.id], spacingMm, verticalUncertaintyMm });
    const row = profile.segments[0];
    if (!row?.coverage || row.samples.length < 2) throw new Error("The selected pipe has no readable plotted profile.");
    const series: ProfileSeries[] = [];
    let island: PlotPoint[] = [];
    const finishIsland = () => {
      if (island.length) series.push({ id: `ground-${series.length + 1}`, label: "", points: island });
      island = [];
    };
    for (const point of row.samples) {
      if (point.groundElevationMm === null) finishIsland();
      else island.push({ stationMm: point.stationMm, elevationMm: point.groundElevationMm });
    }
    finishIsland();
    series.push(
      { id: "crown", label: "", style: "dashed", points: row.samples.map((p) => ({ stationMm: p.stationMm, elevationMm: p.crownElevationMm })) },
      { id: "invert", label: "", style: "halftone", points: row.samples.map((p) => ({ stationMm: p.stationMm, elevationMm: p.invertElevationMm })) },
    );
    const uncertainty = profile.verticalUncertaintyMm;
    const elevations = row.samples.flatMap((p) => p.groundElevationMm === null ? [p.invertElevationMm, p.crownElevationMm]
      : [p.invertElevationMm, p.crownElevationMm, p.groundElevationMm - (uncertainty ?? 0), p.groundElevationMm + (uncertainty ?? 0)]);
    if (!elevations.every(Number.isFinite)) throw new Error("The profile elevations could not be plotted as finite values.");
    const min = Math.min(...elevations);
    const max = Math.max(...elevations);
    const padding = Math.max(50, (max - min) * 0.06);
    const style = options?.unit === "ft" || options?.unit === "in" ? "us_feet" : "metric";
    const box: ProfileViewSpec = { startStationMm: 0, endStationMm: row.lengthMm, minElevationMm: min - padding, maxElevationMm: max + padding,
      horizontalScale: 1, verticalScale: 1, stationStyle: style, series };
    const margins = profileLayoutMetrics(box);
    const spec = { ...box, horizontalScale: row.lengthMm / (WIDTH_MM - margins.leftMarginMm - margins.rightMarginMm),
      verticalScale: (box.maxElevationMm - box.minElevationMm) / (FRAME_HEIGHT_MM - margins.topMarginMm - margins.bottomMarginMm) };
    const layout = profileLayoutMetrics(spec);
    const primitives = drawProfileView(spec, { center: { x: WIDTH_MM / 2, y: TOP_MM + FRAME_HEIGHT_MM / 2 },
      size: { x: WIDTH_MM, y: FRAME_HEIGHT_MM }, scale: spec.horizontalScale });
    const px = (station: number) => layout.leftMarginMm + station / spec.horizontalScale;
    const py = (elevation: number) => TOP_MM + layout.topMarginMm + (spec.maxElevationMm - elevation) / spec.verticalScale;
    for (const point of row.samples) {
      const x = px(point.stationMm);
      if (point.groundElevationMm === null) {
        const y = TOP_MM + layout.topMarginMm + layout.plotHeightMm - 1.5;
        primitives.push(
          { kind: "line", a: { x: x - 0.8, y: y - 0.8 }, b: { x: x + 0.8, y: y + 0.8 }, pen: "thin" },
          { kind: "line", a: { x: x - 0.8, y: y + 0.8 }, b: { x: x + 0.8, y: y - 0.8 }, pen: "thin" },
        );
        continue;
      }
      const y = py(point.groundElevationMm);
      if (uncertainty !== null && uncertainty > 0) {
        const upper = py(point.groundElevationMm + uncertainty);
        const lower = py(point.groundElevationMm - uncertainty);
        primitives.push({ kind: "line", a: { x, y: upper }, b: { x, y: lower }, pen: "thin", tone: "halftone" },
          { kind: "line", a: { x: x - 0.6, y: upper }, b: { x: x + 0.6, y: upper }, pen: "thin", tone: "halftone" },
          { kind: "line", a: { x: x - 0.6, y: lower }, b: { x: x + 0.6, y: lower }, pen: "thin", tone: "halftone" });
      }
      primitives.push({ kind: "circle", at: { x, y }, r: 0.55, pen: "medium" });
    }
    const notes: Primitive[] = [
      { kind: "text", at: { x: 8, y: 7 }, text: "Sampled utility ground profile", size: 3.8, anchor: "start", bold: true },
      { kind: "text", at: { x: 8, y: 13 }, text: `Saved model revision ${model.revision}  |  Terrain ${short(surface.id)} (v${surface.version})`, size: 2.4, anchor: "start" },
      { kind: "text", at: { x: 8, y: 18 }, text: `Pipe ${short(pipe.id)} (v${pipe.version})  |  Station and elevation in ${style === "metric" ? "m" : "ft"}`, size: 2.4, anchor: "start" },
      { kind: "text", at: { x: 8, y: 134 }, text: `Ground known at ${row.coverage.known}/${row.coverage.requested} stations. Crosses mark missing ground. Steps at most ${profile.spacingMm} mm.`, size: 2.4, anchor: "start" },
      { kind: "text", at: { x: 8, y: 140 }, text: `Ground dots / solid line  |  Crown dashed / invert grey  |  Vertical uncertainty ${uncertainty === null ? "not supplied" : `±${uncertainty} mm`}`, size: 2.4, anchor: "start" },
      { kind: "text", at: { x: 8, y: 146 }, text: "Sampled reference only. Lines between stations are not continuous ground or minimum-cover proof.", size: 2.4, anchor: "start" },
    ];
    const svg = sceneToSvg({ paper: { x: WIDTH_MM, y: HEIGHT_MM }, revision: model.revision, primitives: [...primitives, ...notes],
      tags: [], dimensions: [], details: [], schedule: [] });
    return { bytes: new TextEncoder().encode(svg), fileName: fileName ?? "sampled-utility-ground-profile.svg",
      summary: `Sampled utility profile with ground at ${row.coverage.known} of ${row.coverage.requested} stations.`,
      warnings: row.coverage.known === row.coverage.requested ? [] : ["The selected terrain has missing ground at some plotted stations."],
      counts: { stations: row.coverage.requested, groundKnown: row.coverage.known, groundMissing: row.coverage.missingStationsMm.length } };
  },
};
