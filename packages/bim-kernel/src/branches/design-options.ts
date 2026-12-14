import { planRingRelation } from "../placement/area-holes";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { Command } from "../commands";
import { resolveLevelRef } from "../levels";
import { polygonAreaAndCentroid } from "../placement/geometric-math";
import { SITE_ID } from "../site";
import type { BimElement, Vec2 } from "../types";

export type DesignIntent = {
  readonly phase: string;
  readonly baseRevision: number;
  readonly systems: readonly { readonly id: string; readonly source: string; readonly priority: "required" | "preferred"; readonly weight?: number }[];
  readonly relations: readonly DesignRelation[];
};
export type DesignRelation = { readonly first: string; readonly second: string; readonly source: string } & (
  | { readonly rule: "keep_apart" }
  | { readonly rule: "shared_edge"; readonly weight: number }
);

export type DesignProgramInput = Omit<DesignOptionBrief, "intent" | "program"> & {
  readonly intent: DesignIntent;
  readonly entry: "new" | "sketch" | "revise" | "existing_drawing" | "add_level";
  readonly unit: "m2" | "ft2";
  readonly program: readonly (Omit<DesignOptionBrief["program"][number], "minimumArea" | "source"> & {
    readonly minimum: number; readonly source: string;
  })[];
};

export interface DesignOptionBrief {
  readonly intent?: DesignIntent;
  readonly title: string;
  /** References passed explicitly by the reviewer, never read from private notes. */
  readonly sources: readonly string[];
  /** A native slab whose plan outline and level define the retained envelope. */
  readonly envelopeId: string;
  /** Exact native level IDs when the brief must also retain elevation. */
  readonly levelIds?: readonly string[];
  readonly program: readonly {
    readonly source?: string;
    readonly weight?: number;
    readonly id: string;
    readonly label: string;
    readonly minimumArea: Measure;
    readonly priority: "required" | "preferred";
    /** For this pilot, lock the selected native record's plan outline and level. */
    readonly retainOutline?: boolean;
  }[];
}

type Shape = { readonly level: string; readonly levelElevation?: Measure; readonly outline: readonly Vec2[]; readonly area: Measure };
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
  readonly systems?: readonly { readonly id: string; readonly status: "met" | "absent" | "unread" | "unsupported" }[];
  readonly basis: Basis;
  readonly program: readonly DesignRow[];
};

const limit = 24;
const text = (value: string) => typeof value === "string" && value.trim().length > 0 && value.length <= 160;
const own = (elements: SnapshotElements, id: string) => Object.hasOwn(elements, id) ? elements[id] : undefined;

/** The entry path and display unit stay in the receipt, outside the canonical constraints. */
export function prepareDesignProgram(input: DesignProgramInput) {
  if (!["new", "sketch", "revise", "existing_drawing", "add_level"].includes(input.entry) ||
      !["ft2", "m2"].includes(input.unit) || !input.intent || !input.program.length || input.program.length > limit) {
    throw new Error("Choose an entry path, phase, base revision, area unit and one to 24 spaces.");
  }
  const { entry, unit, program, ...metadata } = input;
  const brief: DesignOptionBrief = { ...metadata, sources: [...metadata.sources],
    levelIds: [...(metadata.levelIds ?? [])],
    intent: { ...input.intent, systems: input.intent.systems.map(s => ({ ...s })), relations: input.intent.relations.map(r => ({ ...r })) },
    program: program.map(({ minimum, ...row }) => {
      const area = measure("area", minimum, unit);
      return { ...row, minimumArea: measure("area", Number(area.value.toPrecision(14)), "m2") };
    }) };
  const problem = designOptionBriefProblem(brief);
  if (problem) throw new Error(problem);
  // Explain explicit intake choices without treating the entry path as a constraint.
  const sourceUse = brief.sources.map(source => ({
    source,
    spaces: input.program.filter(row => row.source === source).map(row => row.id),
    systems: input.intent.systems.filter(row => row.source === source).map(row => row.id),
    relations: input.intent.relations.filter(row => row.source === source).map(({ first, second, rule }) => ({ first, second, rule })),
  }));
  return { entry, unit, sourceUse, brief, briefDigest: briefDigest(brief) };
}

const validWeight = (n: number) => Number.isSafeInteger(n) && n >= 1 && n <= 100;
export function designOptionBriefProblem(brief: DesignOptionBrief): string | null {
  if (!text(brief.title) || !text(brief.envelopeId) || brief.sources.length > 12 || !brief.sources.every(text) ||
      brief.program.length < 1 || brief.program.length > limit) return "Name a brief, its native envelope and up to 24 program spaces.";
  const ids = new Set([brief.envelopeId, SITE_ID]);
  if ((brief.levelIds?.length ?? 0) > 8) return "Name up to eight native levels for an elevation check.";
  for (const id of brief.levelIds ?? []) {
    if (!text(id) || ids.has(id)) return "Name distinct native level IDs that are not program or envelope IDs.";
    ids.add(id);
  }
  for (const row of brief.program) {
    if (!text(row.id) || !text(row.label) || ids.has(row.id) || row.minimumArea?.kind !== "area" ||
        !Number.isFinite(row.minimumArea.value) || row.minimumArea.value <= 0 ||
        (row.priority !== "required" && row.priority !== "preferred")) {
      return "Use distinct stable space IDs and positive typed minimum areas with explicit priorities.";
    }
    if ((row.weight !== undefined && (row.priority !== "preferred" || !validWeight(row.weight))) ||
        ((brief.intent || row.source !== undefined) && (!row.source || !brief.sources.includes(row.source)))) {
      return "Cite a listed source for each space. Only preferences take weights from 1 to 100.";
    }
    ids.add(row.id);
  }
  if (brief.intent) {
    const { phase, baseRevision, systems, relations } = brief.intent;
    if (!text(phase) || !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
        systems.length > limit || relations.length > limit) return "Name a phase and base revision with at most 24 systems and 24 relationships.";
    for (const system of systems) {
      if (!text(system.id) || ids.has(system.id) || !brief.sources.includes(system.source) ||
          !["required", "preferred"].includes(system.priority) ||
          (system.weight !== undefined && (system.priority !== "preferred" || !validWeight(system.weight)))) return "Check system IDs, priorities, sources and weights.";
      ids.add(system.id);
    }
    const pairs = new Set<string>();
    for (const r of relations) {
      const pair = JSON.stringify([r.first, r.second].sort());
      if (!brief.sources.includes(r.source) || pairs.has(pair) || r.first === r.second ||
          ![r.first, r.second].every(id => brief.program.some(s => s.id === id)) ||
          (r.rule !== "keep_apart" && (r.rule !== "shared_edge" || !validWeight(r.weight)))) {
        return "Choose two distinct program spaces, one rule per pair, a listed source and a valid preference weight.";
      }
      pairs.add(pair);
    }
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
  return [SITE_ID, brief.envelopeId, ...(brief.levelIds ?? []), ...brief.program.map((row) => row.id), ...(brief.intent?.systems.map(s => s.id) ?? [])];
}

function briefDigest(brief: DesignOptionBrief): string {
  const { title, sources, envelopeId, program } = brief;
  return `sha256:${sha256HexOf(canonicalJson({ title, sources, envelopeId, levelIds: brief.levelIds ?? [],
    ...(brief.intent ? { intent: brief.intent } : {}),
    program: program.map(({ id, label, minimumArea, priority, retainOutline, weight, source }) =>
      ({ id, label, ...(weight ? { weight } : {}), ...(source ? { source } : {}), minimumArea: { kind: minimumArea.kind, value: minimumArea.value }, priority, retainOutline: retainOutline === true })),
  }))}`;
}

/** Plan-outline scope only, read by ID. No note, private value, room name, or source file is inspected. */
export function measureDesignOption(brief: DesignOptionBrief, elements: SnapshotElements): DesignOptionEvidence {
  const problem = designOptionBriefProblem(brief);
  if (problem) return { status: "unreviewed", reason: problem };
  const slab = own(elements, brief.envelopeId);
  const site = own(elements, SITE_ID);
  const levelIds = brief.levelIds ?? [];
  const levels = levelIds.flatMap((id) => {
    const level = own(elements, id);
    return level?.kind === "level" && level.id === id && Number.isFinite(level.elevationMm) ? [level] : [];
  });
  const withLevel = (value: Shape | null) => {
    if (!value || !levelIds.length) return value;
    if (levels.length !== levelIds.length) return null;
    const found = resolveLevelRef(levels, value.level);
    return found.ok ? { ...value, level: found.level.id, levelElevation: measure("length", found.level.elevationMm, "mm") } : null;
  };
  const crs = site?.kind === "site" ? site.crs : undefined;
  const frame = site?.kind === "site" && site.id === SITE_ID ? canonicalJson({
    basePoint: site.basePoint, shared: site.basePointShared,
    crs: crs && { code: crs.crsCode, horizontal: crs.horizontalDatum, vertical: crs.verticalDatum,
      unit: crs.linearUnit, gridScaleFactor: crs.gridScaleFactor },
    trueNorth: site.trueNorthDeg, workingAngle: site.workingAngleDeg, surveyPoint: site.surveyPoint,
  }) : site === null ? "local_model_frame" : null;
  return { status: "measured", title: brief.title, briefDigest: briefDigest(brief), sources: [...brief.sources], scope: "selected_native_plan_outlines",
    ...(brief.intent ? { systems: brief.intent.systems.map(({ id }) => {
      const el = own(elements, id);
      return { id, status: el === undefined ? "unread" as const : el === null ? "absent" as const :
        el.id === id && el.kind === "mep_system" ? "met" as const : "unsupported" as const };
    }) } : {}),
    basis: { envelope: slab ? withLevel(shapeOf(slab, brief.envelopeId, true)) : null, frame },
    program: brief.program.map((entry): DesignRow => {
      const row = { id: entry.id, label: entry.label, minimumArea: entry.minimumArea, priority: entry.priority };
      const el = own(elements, entry.id);
      if (el == null) return { ...row, shape: null, status: el === null ? "absent" : "unread" };
      const footprint = withLevel(shapeOf(el, entry.id));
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
  const systems = (brief.intent?.systems ?? []).map((s, i) => {
    const row = option.systems?.[i];
    return { ...s, status: row?.id === s.id ? row.status : "unread" as const };
  });
  const relations = (brief.intent?.relations ?? []).map(r => {
    const find = (id: string) => option.program.find(row => row.id === id)?.shape;
    const a = find(r.first), b = find(r.second);
    // Different level IDs do not prove a keep-out. We only review one plan at a time.
    const contact = !a || !b || a.level !== b.level ? "invalid"
      : planRingRelation(a.outline, b.outline);
    const status: "met" | "missed" | "unreviewed" = contact === "invalid" ? "unreviewed" :
      contact === (r.rule === "keep_apart" ? "separate" : "shared_edge") ? "met" : "missed";
    return { ...r, status } as const;
  });
  const preferences = [
    ...program.flatMap((r, i) => r.priority === "preferred" ? [{ id: r.id, weight: brief.program[i]!.weight ?? 1, status: r.status }] : []),
    ...systems.flatMap(s => s.priority === "preferred" ? [{ id: s.id, weight: s.weight ?? 1, status: s.status }] : []),
    ...relations.flatMap(r => r.rule === "shared_edge" ? [{ id: r.first, neighbor: r.second, weight: r.weight, status: r.status }] : []),
  ];
  const score = { earned: preferences.reduce((n, r) => n + (r.status === "met" ? r.weight : 0), 0),
    possible: preferences.reduce((n, r) => n + r.weight, 0), preferences };
  const blocked = relations.some(r => r.rule === "keep_apart" && r.status === "missed") ||
    systems.some(s => s.priority === "required" && s.status === "absent") || [frame, envelope, ...program.map((row) => row.retained)].some((value) => value === "changed") ||
    program.some((row) => row.priority === "required" && row.status === "below_target");
  const unread = relations.some(r => r.rule === "keep_apart" && r.status === "unreviewed") ||
    systems.some(s => s.priority === "required" && s.status !== "met") || [frame, envelope, ...program.map((row) => row.retained)].some((value) => value === "unreviewed") ||
    program.some((row) => row.priority === "required" && row.status !== "met");
  return { status: blocked ? "blocked" as const : unread ? "unreviewed" as const : "compared" as const,
    scope: "selected_native_plan_outlines" as const, briefDigest: digest, frame, envelope, program, systems, relations, score };
}

export type DesignOptionPair = { readonly status: "unreviewed"; readonly reason: string } | {
  readonly status: "laid_out";
  readonly ratio: number;
  readonly frames: readonly {
    readonly decision: "blocked" | "unreviewed" | "compared";
    readonly outlines: readonly { readonly kind: "envelope" | "held" | "program"; readonly points: readonly Vec2[] }[];
    readonly summaries: readonly string[];
  }[];
};

/** Place two comparable native plan outlines using one bounds, orientation and scale. Coordinates are paper mm. */
export function layoutDesignOptionPair(
  brief: DesignOptionBrief, base: DesignOptionEvidence, left: DesignOptionEvidence, right: DesignOptionEvidence,
): DesignOptionPair {
  const stop = (reason: string): DesignOptionPair => ({ status: "unreviewed", reason });
  if (left.status !== "measured" || right.status !== "measured" || !left.basis.envelope || !right.basis.envelope) {
    return stop("Both options need readable native slab outlines.");
  }
  const leftCheck = compareDesignOption(brief, base, left), rightCheck = compareDesignOption(brief, base, right);
  if (leftCheck.frame !== "retained" || rightCheck.frame !== "retained" || !leftCheck.program || !rightCheck.program) {
    return stop("Both options need the same brief and native coordinate frame.");
  }
  const raw = [left, right].map((e) => {
    const records = [{ kind: "envelope" as const, shape: e.basis.envelope! }];
    return [
      ...records,
      ...brief.program.flatMap((row, i) => {
        const reported = e.program[i];
        return reported?.id === row.id && reported.shape && reported.shape.level === e.basis.envelope?.level
          ? [{ kind: row.retainOutline ? "held" as const : "program" as const, shape: reported.shape }]
          : [];
      }),
    ];
  });
  if (raw.some((rows) => rows.length !== brief.program.length + 1)) return stop("Draw one level at a time with all selected outlines readable.");
  const coords = raw.flatMap((rows) => rows.flatMap((row) => row.shape.outline));
  if (coords.length < 6 || coords.length > 2000 || coords.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    return stop("Select no more than 2,000 readable plan vertices.");
  }
  const x = coords.map((p) => p.x), y = coords.map((p) => p.y);
  const minX = Math.min(...x), maxY = Math.max(...y);
  const w = Math.max(...x) - minX, h = maxY - Math.min(...y);
  if (!(w > 0 && h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return stop("The native plan extent could not be measured.");
  const ratio = Math.ceil(Math.max(w / 245, h / 170, 1));
  const checks = [leftCheck, rightCheck] as const;
  return { status: "laid_out", ratio, frames: raw.map((rows, i) => ({
    decision: checks[i]!.status,
    summaries: [`Preferences ${checks[i]!.score!.earned}/${checks[i]!.score!.possible} points. Required checks take precedence.`,
      ...checks[i]!.program!.slice(0, 8).map((row) => {
      const actual = row.area ? `${measureIn(row.area, "m2").toFixed(2)} m²` : "not measured";
      const delta = row.deltaArea ? `${measureIn(row.deltaArea, "m2").toFixed(2)} m² vs base` : "no delta";
      return `${row.label} · ${actual} · ${delta} · ${row.status.replaceAll("_", " ")}${row.retained === "not_requested" ? "" : ` · lock ${row.retained}`}`;
    })],
    outlines: rows.map(({ kind, shape }) => ({ kind, points: shape.outline.map((p) => ({
      x: 45 + i * 275 + (p.x - minX) / ratio, y: 120 + (maxY - p.y) / ratio,
    })) })),
  })) };
}

/** Create ordinary native drawing commands for the supplied plan evidence, never authority or branch edits. */
export function designOptionPairSheetCommands(layout: Extract<DesignOptionPair, { status: "laid_out" }>, spec: {
  readonly sheetId: string;
  readonly number: string;
  readonly titles: readonly [string, string];
}): readonly Command[] {
  const { sheetId, titles } = spec;
  const sheet: Command = { type: "create_sheet", sheetId, number: spec.number, name: "DESIGN OPTIONS — PLAN REVIEW",
    discipline: "general", group: "General" };
  const note = (id: string, x: number, y: number, width: number, text: string): Command => ({
    type: "create_text_note", itemId: `${sheetId}-${id}`, ownerId: sheetId, at: { x, y }, width,
    textSize: 3, paragraphs: [{ runs: [{ text }] }],
  });
  return [
    sheet,
    note("key", 45, 50, 520, `SAME-SCALE PLAN REVIEW 1:${layout.ratio}   •   Solid envelope   •   Dashed retained space   •   Thin program space`),
    note("scope", 45, 68, 520, "Selected outlines only. This sheet does not issue, accept or merge either option."),
    ...layout.frames.flatMap((frame, i): Command[] => [
      note(`label-${i}`, 45 + i * 275, 97, 245, `${titles[i]} — ${frame.decision}`),
      ...frame.outlines.map((row, j): Command => ({
        type: "add_drawing_item", itemId: `${sheetId}-outline-${i}-${j}`, ownerId: sheetId,
        shape: "polyline", closed: true, points: [...row.points],
        lineStyle: { pattern: row.kind === "held" ? "dashed" : "solid", weight: row.kind === "envelope" ? "medium" : "thin" },
      })),
      { type: "create_text_note", itemId: `${sheetId}-facts-${i}`, ownerId: sheetId, at: { x: 45 + i * 275, y: 310 }, width: 245,
        textSize: 2.8, paragraphs: [
          { runs: [{ text: "Selected areas and retained outlines (first eight)", bold: true }] },
          ...frame.summaries.map((text) => ({ runs: [{ text }] })),
        ] },
    ]),
  ];
}
