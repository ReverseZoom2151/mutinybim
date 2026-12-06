import { measure, type Measure } from "@permitzip/bim-units";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { polygonAreaAndCentroid } from "../placement/geometric-math";
import { SITE_ID } from "../site";
import type { BimElement, Vec2 } from "../types";

export interface DesignOptionBrief {
  readonly title: string;
  /** References passed explicitly by the reviewer, never read from private notes. */
  readonly sources: readonly string[];
  /** A native slab whose plan outline and level define the retained envelope. */
  readonly envelopeId: string;
  readonly program: readonly {
    readonly id: string;
    readonly label: string;
    readonly minimumArea: Measure;
    readonly priority: "required" | "preferred";
    /** For this pilot, lock the selected native record's plan outline and level. */
    readonly retainOutline?: boolean;
  }[];
}

type Shape = { readonly level: string; readonly outline: readonly Vec2[]; readonly area: Measure };
type ProgramEntry = DesignOptionBrief["program"][number];
type DesignRow = {
  readonly id: string;
  readonly label: string;
  readonly minimumArea: Measure;
  readonly priority: ProgramEntry["priority"];
  readonly shape: Shape | null;
  readonly status: "met" | "below_target" | "unread" | "absent" | "unsupported";
};
type SnapshotElements = Readonly<Record<string, BimElement | null | undefined>>;
type Basis = { readonly envelope: Shape | null; readonly frame: string | null };
export type DesignOptionEvidence = { readonly status: "unreviewed"; readonly reason: string } | {
  readonly status: "measured";
  readonly title: string;
  readonly briefDigest: string;
  readonly sources: readonly string[];
  readonly scope: "selected_native_plan_outlines";
  readonly basis: Basis;
  readonly program: readonly DesignRow[];
};

const limit = 24;
const text = (value: string) => typeof value === "string" && value.trim().length > 0 && value.length <= 160;
const own = (elements: SnapshotElements, id: string) => Object.hasOwn(elements, id) ? elements[id] : undefined;

export function designOptionBriefProblem(brief: DesignOptionBrief): string | null {
  if (!text(brief.title) || !text(brief.envelopeId) || brief.sources.length > 12 || !brief.sources.every(text) ||
      brief.program.length < 1 || brief.program.length > limit) return "Name a brief, its native envelope and up to 24 program spaces.";
  const ids = new Set([brief.envelopeId, SITE_ID]);
  for (const row of brief.program) {
    if (!text(row.id) || !text(row.label) || ids.has(row.id) || row.minimumArea?.kind !== "area" ||
        !Number.isFinite(row.minimumArea.value) || row.minimumArea.value <= 0 ||
        (row.priority !== "required" && row.priority !== "preferred")) {
      return "Use distinct stable space IDs and positive typed minimum areas with explicit priorities.";
    }
    ids.add(row.id);
  }
  return null;
}

function shape(level: string | undefined, outline: readonly Vec2[]): Shape | null {
  if (!level || outline.length < 3 || outline.length > 256 ||
      !outline.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) return null;
  // Canonicalize start and winding without changing the saved outline coordinates.
  const key = (p: Vec2) => [p.x, p.y] as const;
  const min = outline.reduce((best, point, i) => point.x < outline[best]!.x ||
    (point.x === outline[best]!.x && point.y < outline[best]!.y) ? i : best, 0);
  const rotate = (direction: 1 | -1) => outline.map((_, i) => {
    const [x, y] = key(outline[(min + direction * i + outline.length) % outline.length]!);
    return { x, y };
  });
  const a = rotate(1), b = rotate(-1);
  const normalized = canonicalJson(a) < canonicalJson(b) ? a : b;
  const { areaMm2 } = polygonAreaAndCentroid(normalized);
  return Number.isFinite(areaMm2) && areaMm2 > 0 ? { level, outline: normalized, area: measure("area", areaMm2, "mm2") } : null;
}

function shapeOf(el: BimElement, id: string, envelope = false): Shape | null {
  if (el.id !== id) return null;
  if (envelope) return el.kind === "slab" ? shape(el.partition?.level, el.outline) : null;
  if (el.kind === "room") return shape(el.partition?.level, el.outline);
  // Derived/bounded spaces can depend on records outside the selected evidence.
  if (el.kind === "space" && el.bounds.kind === "outline") return shape(el.levelId, el.bounds.outline);
  return null;
}

export function designOptionSelectedIds(brief: DesignOptionBrief): readonly string[] {
  return [SITE_ID, brief.envelopeId, ...brief.program.map((row) => row.id)];
}

function briefDigest(brief: DesignOptionBrief): string {
  const { title, sources, envelopeId, program } = brief;
  return `sha256:${sha256HexOf(canonicalJson({ title, sources, envelopeId,
    program: program.map(({ id, label, minimumArea, priority, retainOutline }) =>
      ({ id, label, minimumArea: { kind: minimumArea.kind, value: minimumArea.value }, priority, retainOutline: retainOutline === true })),
  }))}`;
}

/** Plan-outline scope only, read by ID. No note, private value, room name, or source file is inspected. */
export function measureDesignOption(brief: DesignOptionBrief, elements: SnapshotElements): DesignOptionEvidence {
  const problem = designOptionBriefProblem(brief);
  if (problem) return { status: "unreviewed", reason: problem };
  const slab = own(elements, brief.envelopeId);
  const site = own(elements, SITE_ID);
  const crs = site?.kind === "site" ? site.crs : undefined;
  const frame = site?.kind === "site" && site.id === SITE_ID ? canonicalJson({
    basePoint: site.basePoint, shared: site.basePointShared,
    crs: crs && { code: crs.crsCode, horizontal: crs.horizontalDatum, vertical: crs.verticalDatum,
      unit: crs.linearUnit, gridScaleFactor: crs.gridScaleFactor },
    trueNorth: site.trueNorthDeg, workingAngle: site.workingAngleDeg, surveyPoint: site.surveyPoint,
  }) : site === null ? "local_model_frame" : null;
  return { status: "measured", title: brief.title, briefDigest: briefDigest(brief), sources: [...brief.sources], scope: "selected_native_plan_outlines",
    basis: { envelope: slab ? shapeOf(slab, brief.envelopeId, true) : null, frame },
    program: brief.program.map((entry): DesignRow => {
      const row = { id: entry.id, label: entry.label, minimumArea: entry.minimumArea, priority: entry.priority };
      const el = own(elements, entry.id);
      if (el == null) return { ...row, shape: null, status: el === null ? "absent" : "unread" };
      const footprint = shapeOf(el, entry.id);
      if (!footprint) return { ...row, shape: null, status: "unsupported" };
      return { ...row, shape: footprint, status: footprint.area.value >= entry.minimumArea.value ? "met" : "below_target" };
    }) };
}

type Retention = "retained" | "changed" | "unreviewed";
const retention = (a: unknown, b: unknown): Retention =>
  a == null || b == null ? "unreviewed" : canonicalJson(a) === canonicalJson(b) ? "retained" : "changed";

export function compareDesignOption(brief: DesignOptionBrief, baseline: DesignOptionEvidence, option: DesignOptionEvidence) {
  if (baseline.status !== "measured" || option.status !== "measured" || designOptionBriefProblem(brief)) {
    return { status: "unreviewed" as const, reason: "Measure both options against the same valid design brief." };
  }
  const digest = briefDigest(brief);
  if (baseline.briefDigest !== digest || option.briefDigest !== digest) {
    return { status: "unreviewed" as const, reason: "The brief changed. Review both options against the current brief." };
  }
  const frame = retention(baseline.basis.frame, option.basis.frame);
  const envelope = retention(baseline.basis.envelope, option.basis.envelope);
  const program = brief.program.map((entry, i) => {
    const before = baseline.program[i], after = option.program[i];
    const aligned = before?.id === entry.id && after?.id === entry.id;
    const a = aligned ? before.shape : null, b = aligned ? after.shape : null;
    const retained = entry.retainOutline ? retention(a, b) : "not_requested" as const;
    return { id: entry.id, label: entry.label, priority: entry.priority, retained,
      status: aligned ? after.status : "unread" as const,
      area: b?.area ?? null,
      deltaArea: frame === "retained" && a && b ? measure("area", b.area.value - a.area.value, "m2") : null };
  });
  const blocked = [frame, envelope, ...program.map((row) => row.retained)].some((value) => value === "changed") ||
    program.some((row) => row.priority === "required" && row.status === "below_target");
  const unread = [frame, envelope, ...program.map((row) => row.retained)].some((value) => value === "unreviewed") ||
    program.some((row) => row.priority === "required" && row.status !== "met");
  return { status: blocked ? "blocked" as const : unread ? "unreviewed" as const : "compared" as const,
    scope: "selected_native_plan_outlines" as const, briefDigest: digest, frame, envelope, program };
}
