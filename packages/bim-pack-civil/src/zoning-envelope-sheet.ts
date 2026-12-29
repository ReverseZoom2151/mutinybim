import { asElementId, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass } from "./site-zoning";
import { formatter } from "./site-yield";
import { EDGE_ROLES, evaluateUncheckedZoningEnvelope, type UncheckedZoningEnvelopeInput, type ZoningEnvelopeInput, type ZoningEnvelopeResult } from "./zoning-envelope";

/**
 * The zoning envelope as a live calculation sheet (`CALC_SHEET_POINT`). The
 * block's subject is the parcel; its options are the edge roles and the
 * stated setbacks, flat. Each time the sheet draws or prints, the template
 * derives the footprint again from the parcel as it is now and checks the
 * drawn setback zone against it: move a parcel corner, change a stored
 * setback or redraw the setback zone, and the sheet follows. With a height
 * cap it also shows the envelope solid, and with a massing group the group's
 * height against the cap: move or add a floor and the sheet follows. Nothing
 * is cached.
 */

export const ZONING_ENVELOPE_SHEET_ID = "civil.zoning_envelope";

const MM2_PER_FT2 = 304.8 * 304.8;

/** An envelope input as a sheet block's subject and flat options. Roles are one comma-separated string. */
export function zoningEnvelopeSheetOptions(input: ZoningEnvelopeInput): { readonly subjectId: string; readonly options: Readonly<Record<string, string | number | boolean>> } {
  const o: Record<string, string | number | boolean> = { display: input.display };
  if (input.edges !== undefined) o.edges = input.edges.join(",");
  if (input.drawnZoneId !== undefined) o.drawnZoneId = input.drawnZoneId;
  for (const role of EDGE_ROLES) {
    const s = input.setbacks?.[role];
    if (!s) continue;
    o[role] = "fromParcel" in s ? "parcel" : s.valueMm;
    if (s.source !== undefined) o[`${role}Source`] = s.source;
    if (s.verified !== undefined) o[`${role}Verified`] = s.verified;
  }
  const h = input.height;
  if (h) {
    o.heightMm = h.valueMm;
    o.heightSource = h.source;
    if (h.verified !== undefined) o.heightVerified = h.verified;
    if (h.measuredFrom === "lowest_floor") o.heightFrom = "lowest_floor";
    else if (h.measuredFrom) {
      o.heightFrom = h.measuredFrom.elevationMm;
      o.heightFromSource = h.measuredFrom.source;
    }
  }
  if (input.massingGroupId !== undefined) o.massingGroupId = input.massingGroupId;
  return { subjectId: input.parcelId, options: o };
}

/** The envelope input back from a block's subject and options. A wrong type is passed on, so the read refuses it by name. */
export function zoningEnvelopeInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): UncheckedZoningEnvelopeInput {
  const has = (key: string) => options[key] !== undefined;
  const setbacks: Record<string, unknown> = {};
  for (const role of EDGE_ROLES) {
    if (!has(role)) continue;
    const verified = has(`${role}Verified`) ? { verified: options[`${role}Verified`] } : {};
    const source = has(`${role}Source`) ? { source: options[`${role}Source`] } : {};
    setbacks[role] = options[role] === "parcel" ? { fromParcel: true, ...source, ...verified } : { valueMm: options[role], ...source, ...verified };
  }
  const edges = options.edges;
  const from = options.heightFrom;
  const height = has("heightMm") ? {
    height: {
      valueMm: options.heightMm,
      source: options.heightSource,
      ...(has("heightVerified") ? { verified: options.heightVerified } : {}),
      ...(from === undefined ? {} : { measuredFrom: from === "lowest_floor" ? from : { elevationMm: from, source: options.heightFromSource } }),
    },
  } : {};
  return {
    parcelId: subjectId,
    display: options.display,
    ...(edges === undefined ? {} : { edges: typeof edges === "string" ? edges.split(",").map((r) => r.trim()) : edges }),
    setbacks,
    ...(has("drawnZoneId") ? { drawnZoneId: options.drawnZoneId } : {}),
    ...height,
    ...(has("massingGroupId") ? { massingGroupId: options.massingGroupId } : {}),
  };
}

/** The words the sheet prints for an envelope's state. */
export function zoningEnvelopeStateWords(env: Pick<ZoningEnvelopeResult, "state" | "missing" | "geometry">): string {
  if (env.state === "derived") return env.geometry === "approximate" ? "DERIVED (APPROXIMATE)" : "DERIVED";
  if (env.state === "blocked") return "NOT DERIVED";
  return env.missing.length > 0 ? "NOT CHECKED (MISSING INPUT)" : "NOT CHECKED (UNVERIFIED)";
}

/** The height cap, its base, the solid and the massing's top, as sheet rows. */
function heightRows(env: ZoningEnvelopeResult, fmt: ReturnType<typeof formatter>, metric: boolean): string[][] {
  const h = env.height;
  if (!h) return [];
  const elevation = (mm: number | null) => (mm === null ? "—" : `${mm < 0 ? "-" : ""}${fmt.length(Math.abs(mm))}`);
  const rows: string[][] = [
    ["Height cap", fmt.length(h.capMm), h.source, h.verified ? "verified" : "UNVERIFIED"],
    ["Measured from", h.measuredFrom === null ? "not stated" : h.measuredFrom === "datum" ? `datum at ${elevation(h.baseMm)}` : `lowest floor, at ${elevation(h.baseMm)}`, h.baseSource ?? "not stated", "—"],
  ];
  const s = env.solid;
  rows.push(s
    ? ["Envelope solid", `${elevation(s.baseMm)} to ${elevation(s.topMm)}, ${metric ? `${(s.volumeMm3 / 1e9).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³` : `${Math.round(s.volumeMm3 / (304.8 ** 3)).toLocaleString("en-US")} cf`}`, "Buildable footprint up to the cap", "—"]
    : ["Envelope solid", "not built", "Needs a footprint, a height cap and its base", "—"]);
  const m = env.massing;
  if (m) {
    rows.push(["Massing top", m.topMm === null ? "—" : `${elevation(m.topMm)}${m.heightMm === null ? "" : `, ${fmt.length(m.heightMm)} above the base`}`, m.groupName ?? m.groupId, m.result === "outside" ? `OVER by ${fmt.length(m.overMm ?? 0)}` : m.result === "inside" ? "within the cap" : "not checked"]);
  }
  return rows;
}

/** The sheet spec for a worked envelope (exported for tests and the Showcase). */
export function zoningEnvelopeSheetSpec(env: ZoningEnvelopeResult): CalcSheetSpec {
  const metric = env.display === "metric";
  const fmt = formatter(env.display);
  const areaUnit = metric ? "m²" : "sf";
  const area = (mm2: number | null) => (mm2 === null ? Number.NaN : Math.round(mm2 / (metric ? 1e6 : MM2_PER_FT2)));
  const resultRows: string[][] = [
    ["Result", zoningEnvelopeStateWords(env)],
    ...(env.drawn ? [["Drawn setback zone", env.drawn.message]] : []),
    ...(env.massing ? [["Massing height", env.massing.message]] : []),
    ...env.reasons.map((r) => ["Why", r]),
  ];
  return {
    template: ZONING_ENVELOPE_SHEET_ID,
    title: `Zoning envelope: ${env.parcelName ?? env.parcelId}`,
    inputs: [
      { key: "parcel_area", label: "Parcel area", unit: areaUnit, bind: { from: "typed", value: area(env.parcelAreaMm2) }, basis: "Parcel outline" },
      {
        key: "footprint_area", label: "Buildable footprint", unit: areaUnit, bind: { from: "typed", value: area(env.footprintAreaMm2) },
        basis: env.footprint === null ? "not derived" : env.geometry === "approximate" ? "Each edge moved in by its setback, corners mitred (approximate)" : "Parcel cut by each edge's setback line",
      },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      {
        title: "Setback per edge",
        headers: ["Edge", "Role", "Length", "Setback", "Source", "Checked"],
        rows: env.edges.map((e) => [
          String(e.index), e.role ?? "—", fmt.length(e.lengthMm), e.setbackMm === null ? "—" : fmt.length(e.setbackMm),
          e.source ?? "not stated", e.setbackMm === null ? "—" : e.verified ? "verified" : "UNVERIFIED",
        ]),
      },
      ...(env.height ? [{ title: "Height and envelope solid", headers: ["Line", "Value", "Source", "Checked"], rows: heightRows(env, fmt, metric) }] : []),
      { title: "Result", headers: ["Line", "Detail"], rows: resultRows },
    ],
    result: { key: "footprint_area", label: "Buildable footprint" },
    reads: [...new Set([
      env.parcelId, ...(env.drawn ? [env.drawn.zoneId] : []),
      ...(env.massing ? [env.massing.groupId, ...env.massing.floorIds, ...env.massing.roofIds, ...env.massing.unreadable.map((u) => u.id)] : []),
    ])].map(asElementId),
  };
}

export const ZONING_ENVELOPE_SHEET: CalcSheetTemplateRow = {
  id: ZONING_ENVELOPE_SHEET_ID,
  label: "Zoning envelope",
  discipline: "civil",
  subjectKinds: ["zone"],
  additionalReads(_model, request) {
    // A setback drawn after a report was cached can become the parcel's match.
    // A slab joining the massing group, or a level moving, can change the height check.
    const id = request.options?.drawnZoneId;
    const groupId = request.options?.massingGroupId;
    return (el) => (id !== undefined ? el.id === id : el.kind === "zone" && isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback))
      || (groupId !== undefined && (el.id === groupId || el.kind === "level" || (el.kind === "slab" && el.groupId === groupId)));
  },
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the parcel (a civil.parcel zone) this envelope is for." };
    const options = request.options?.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const env = evaluateUncheckedZoningEnvelope(model, zoningEnvelopeInputFromSheet(request.subjectId, options), { complete: true, holdsAll: () => true });
    if ("refused" in env) return { refused: `Zoning envelope: ${env.refused}` };
    if (env.state === "blocked" && env.edges.length === 0) return { refused: `Zoning envelope: ${env.reasons.join(" ")}` };
    return zoningEnvelopeSheetSpec(env);
  },
};
