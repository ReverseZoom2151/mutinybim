import {
  add3,
  DEFAULT_UNIT_SYSTEM,
  elementsOfKind,
  insertPartOnRun,
  len3,
  lengthText,
  levelElevationOf,
  nominalInOf,
  runLabel,
  runNeighbours,
  scale3,
  segmentAxis,
  serviceOf,
  straightPiece,
  sub3,
  unitSystemOf,
  type BimElement,
  type Command,
  type EditBatchCommand,
  type ElementId,
  type GhostPlacement,
  type ModelState,
  type PartTypeDefinition,
  type ProposerAnswer,
  type ProposerDef,
  type ProposerRequest,
  type RunPoint,
  type RunSegment,
  type UnitSystem,
} from "@permitzip/bim-kernel";
import { builtinPartType, executeCommand } from "@permitzip/bim-kernel";
import { isPackRefusal } from "@permitzip/bim-kernel/packs";
import { sewerConnectionOf } from "./read";
import { CLEANOUT_PROPOSAL_WORDS } from "../ui";
import { projectPlumbingSettings } from "../routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry, type CleanoutSpacingBand } from "../routing/pipe/plumbing-settings";

/**
 * Cleanouts proposed on a selected drain (round 14 P14). The drain is walked
 * from the selected pieces along its own ends — through bends, transitions
 * and in-line parts, never along branches — and cleanouts are proposed as
 * ghosts where they are usually wanted:
 *
 *   - the upper end of the horizontal drain (also the base of a stack that turns into it),
 *     unless it is a fixture's own short drain (the trap is the way in there),
 *   - each change of direction greater than 45°,
 *   - every 100 ft of developed length,
 *   - where the drain meets the sewer connection.
 *
 * Pieces on several drain lines (a system's horizontal drains, as the script kit gives them) are each
 * proposed on, so every spot `missingCleanoutFindings` flags (base of stack, spacing, change of
 * direction, building exit) gets a cleanout proposed. A spot that already has a cleanout within 3 ft is skipped. Approve puts
 * each cleanout on the pipe through the kernel's `insertPartOnRun`, all in
 * one undo step. Firm or code specifics (spacing for small drains, a
 * jurisdiction's amendments) are the firm's to set; the spacing here is an
 * option with this default.
 */

export const CLEANOUT_PROPOSER_ID = "plumbing.cleanouts";
/** The starter in-line cleanout (4"); other sizes are the same type at the drain's size. */
export const CLEANOUT_INLINE_TYPE_ID = "builtin:plumbing-cleanout-inline@1";

const FT = 304.8;
const IN = 25.4;
const DEFAULT_SPACING_FT = 100;
/** Minimum center-to-center clearance (mm) between two cleanouts so fittings never overlap. */
const CLEANOUT_OVERLAP_CLEARANCE_MM = 600;
/** Clear distance from a bend or an end to the cleanout's near face. */
const CLEAR_MM = 150;

/**
 * Default per-size horizontal drain cleanout spacing (IPC 708.1 / UPC 707.4):
 * 50 ft for horizontal drains <= 3", 100 ft for >= 4". Overridable per-call
 * (`options.spacingFt` or `options.spacingBySize`) or via project
 * `plumbing_settings` (`cleanoutSpacingFt` / `cleanoutSpacingBySize`).
 */
export const DEFAULT_CLEANOUT_SPACING_BY_SIZE: readonly CleanoutSpacingBand[] = [
  { maxNominalIn: 3, spacingFt: 50 },
  { maxNominalIn: 1000, spacingFt: DEFAULT_SPACING_FT },
];

export interface CleanoutSpacingOptions {
  /** Flat override (ft) for all drain sizes. */
  readonly spacingFt?: number;
  /** Per-size bands (`maxNominalIn` ascending -> `spacingFt`). */
  readonly spacingBySize?: readonly CleanoutSpacingBand[];
}

/** Resolve maximum developed cleanout spacing (ft) for a horizontal drain of `nominalIn`. */
export function cleanoutSpacingForSizeFt(nominalIn: number, options: CleanoutSpacingOptions = {}): number {
  if (typeof options.spacingFt === "number" && Number.isFinite(options.spacingFt) && options.spacingFt > 0) {
    return options.spacingFt;
  }
  const bands = options.spacingBySize && options.spacingBySize.length > 0 ? options.spacingBySize : DEFAULT_CLEANOUT_SPACING_BY_SIZE;
  const sorted = [...bands]
    .filter((b) => Number.isFinite(b.maxNominalIn) && b.maxNominalIn > 0 && Number.isFinite(b.spacingFt) && b.spacingFt > 0)
    .sort((a, b) => a.maxNominalIn - b.maxNominalIn);
  const matched = sorted.find((b) => nominalIn <= b.maxNominalIn + 1e-6);
  return matched?.spacingFt ?? sorted[sorted.length - 1]?.spacingFt ?? DEFAULT_SPACING_FT;
}

function parseSpacingBands(raw: unknown): readonly CleanoutSpacingBand[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CleanoutSpacingBand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const maxNominalIn = (item as Record<string, unknown>).maxNominalIn;
    const spacingFt = (item as Record<string, unknown>).spacingFt;
    if (typeof maxNominalIn === "number" && Number.isFinite(maxNominalIn) && maxNominalIn > 0 && typeof spacingFt === "number" && Number.isFinite(spacingFt) && spacingFt > 0) {
      out.push({ maxNominalIn, spacingFt });
    }
  }
  return out.length > 0 ? out : undefined;
}

type Elements = Readonly<Record<string, BimElement>>;

export type CleanoutSpot = "upper_end" | "direction_change" | "spacing" | "sewer_connection";

/** A proposed cleanout: where it goes on which pipe, as the generic ghost plus the run position Approve needs. */
export interface CleanoutGhost extends GhostPlacement {
  readonly segmentId: ElementId;
  /** Along the pipe from its start (mm): where the cleanout's middle goes. */
  readonly atMm: number;
  readonly spot: CleanoutSpot;
  /** The in-line cleanout type at this drain's size. */
  readonly partType: PartTypeDefinition;
}

export interface CleanoutAnswer extends ProposerAnswer {
  readonly ghosts: readonly CleanoutGhost[];
}

interface Piece {
  readonly seg: RunSegment;
  /** True when flow runs from the piece's end to its start (we walked it backwards). */
  readonly reversed: boolean;
  /** The fitting or part we arrived through (null for the first piece). */
  readonly via: BimElement | null;
}

function drainPiece(elements: Elements, id: string): RunSegment | null {
  const el = elements[id];
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return null;
  const system = elements[el.systemId];
  return system?.kind === "mep_system" && serviceOf(system.systemKind) === "drainage" ? el : null;
}

const upright = (seg: RunSegment): boolean => {
  const d = sub3(seg.end, seg.start);
  return Math.abs(d.z) > Math.hypot(d.x, d.y);
};

/** The next drain piece from `seg`'s `end`: directly, through a two-port fitting, or through a part's in-line pair. */
function stepFrom(elements: Elements, seg: RunSegment, end: "start" | "end"): { seg: RunSegment; arrived: "start" | "end"; via: BimElement | null } | null {
  const link = seg.links[end];
  if (!link) return null;
  const next = elements[link.elementId];
  if (next?.kind === "run_segment") return link.port === "start" || link.port === "end" ? { seg: next, arrived: link.port, via: null } : null;
  let out: { elementId: string; port: string } | undefined;
  if (next?.kind === "run_fitting" && !next.host && next.ports.length === 2) out = next.ports.find((p) => p.id !== link.port)?.link;
  if (next?.kind === "part") {
    const others = Object.entries(next.links ?? {}).filter(([port]) => port !== link.port);
    if (others.length === 1) out = others[0]?.[1];
  }
  const target = out ? drainPiece(elements, out.elementId) : null;
  if (!out || !target || (out.port !== "start" && out.port !== "end") || target.systemId !== seg.systemId) return null;
  return { seg: target, arrived: out.port, via: next ?? null };
}

/** The selected drain, upstream first: the horizontal pieces joined end to end with the selection. */
export function drainLine(elements: Elements, selected: readonly string[]): Piece[] {
  const start = selected.map((id) => drainPiece(elements, id)).find((s): s is RunSegment => s !== null && !upright(s));
  if (!start) return [];
  const seen = new Set<string>([start.id]);
  const walk = (from: RunSegment, end: "start" | "end"): Array<{ seg: RunSegment; arrived: "start" | "end"; via: BimElement | null }> => {
    const out: Array<{ seg: RunSegment; arrived: "start" | "end"; via: BimElement | null }> = [];
    let cur = from;
    let leave = end;
    for (let guard = 0; guard < 10_000; guard += 1) {
      const s = stepFrom(elements, cur, leave);
      if (!s || seen.has(s.seg.id) || upright(s.seg)) break;
      seen.add(s.seg.id);
      out.push(s);
      cur = s.seg;
      leave = s.arrived === "start" ? "end" : "start";
    }
    return out;
  };
  const forward = walk(start, "end");
  const backward = walk(start, "start");
  // In start→end order of `start`: backward pieces reversed, then start, then forward.
  const ordered: Array<{ seg: RunSegment; reversed: boolean; via: BimElement | null }> = [];
  for (let i = backward.length - 1; i >= 0; i -= 1) {
    const b = backward[i];
    if (!b) continue;
    // Walking backwards we arrived at b's end that faces `start`: it runs start→end along the line when we arrived at its end.
    ordered.push({ seg: b.seg, reversed: b.arrived !== "end", via: null });
  }
  ordered.push({ seg: start, reversed: false, via: null });
  for (const f of forward) ordered.push({ seg: f.seg, reversed: f.arrived !== "start", via: f.via });
  // Flow runs downhill: the line's higher end is upstream.
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (!first || !last) return [];
  const zOf = (p: { seg: RunSegment; reversed: boolean }, which: "head" | "tail") => {
    const end = (which === "head") !== p.reversed ? "start" : "end";
    return levelElevationOf(elements, p.seg.levelId) + p.seg[end].z;
  };
  const flipped = zOf(last, "tail") > zOf(first, "head") + 0.5;
  const line = flipped ? [...ordered].reverse().map((p) => ({ ...p, reversed: !p.reversed })) : ordered;
  // `via` is what joins a piece to the one before it in flow order.
  return line.map((p, i) => ({ seg: p.seg, reversed: p.reversed, via: i === 0 ? null : joinBetween(elements, line[i - 1]?.seg, p.seg) }));
}

function joinBetween(elements: Elements, a: RunSegment | undefined, b: RunSegment): BimElement | null {
  if (!a) return null;
  for (const end of ["start", "end"] as const) {
    const link = a.links[end];
    if (!link) continue;
    if (link.elementId === b.id) return null;
    const el = elements[link.elementId];
    if (el?.kind === "run_fitting" && el.ports.some((p) => p.link?.elementId === b.id)) return el;
    if (el?.kind === "part" && Object.values(el.links ?? {}).some((l) => l.elementId === b.id)) return el;
  }
  return null;
}

export const isCleanoutPart = (elements: Elements, el: BimElement | null | undefined): boolean => {
  if (el?.kind !== "part") return false;
  const type = elements[el.typeId];
  if (type?.kind === "part_type") {
    if (/cleanout/i.test(`${type.definition.familyName} ${type.definition.typeName}`)) return true;
    const starter = type.definition.typeValues.default_connection_type;
    if (typeof starter === "string" && /^(FCO|WCO|CO)$/i.test(starter.trim())) return true;
  }
  return /cleanout/i.test(el.typeId) || /^(FCO|WCO|CO)(?:[-_\s]|\d|$)/i.test(el.mark.trim());
};

export const isCleanoutFitting = (el: BimElement | null | undefined): boolean => {
  return el?.kind === "run_fitting" && /cleanout/i.test(el.family ?? "");
};

/** The in-line cleanout type at a drain size. */
export function cleanoutInlineType(nominalIn: number): { readonly typeId: string; readonly definition: PartTypeDefinition } | null {
  const base = builtinPartType(CLEANOUT_INLINE_TYPE_ID);
  if (!base) return null;
  if (Math.abs(nominalIn - 4) < 0.01) return { typeId: CLEANOUT_INLINE_TYPE_ID, definition: base.definition };
  const label = `${Math.round(nominalIn * 100) / 100}"`;
  return {
    typeId: `plumbing.cleanout_inline.${String(Math.round(nominalIn * 100)).padStart(4, "0")}`,
    definition: { ...base.definition, typeName: `${label} wye with plug`, typeValues: { ...base.definition.typeValues, connection_size: nominalIn * IN } },
  };
}

/** Most pipe (mm) between a drain's upper end and a fixture for that end to be the fixture's own drain (its trap arm and tail). */
const FIXTURE_DRAIN_MAX_MM = 1800;

/**
 * Whether the line's upper end is a fixture's own short drain: going upstream from it, through two-port
 * fittings and pipe (under 1800 mm, the height the trap check takes for a stack), it reaches a fixture.
 * The fixture's trap is the way in there, so the drain's upper end needs no cleanout of its own.
 */
function headServesFixture(elements: Elements, line: readonly Piece[]): boolean {
  const first = line[0];
  if (!first) return false;
  let link = first.seg.links[first.reversed ? "end" : "start"];
  let piped = 0;
  for (let hop = 0; link && hop < 8; hop += 1) {
    const el: BimElement | undefined = elements[link.elementId];
    if (el?.kind === "part") {
      // A fixture: a part this drain ends at, not an in-line part the drain runs on through (a second link on the same system).
      const onDrain = Object.values(el.links ?? {}).filter((l) => {
        const to = elements[l.elementId];
        return (to?.kind === "run_segment" || to?.kind === "run_fitting") && to.systemId === first.seg.systemId;
      });
      return !isCleanoutPart(elements, el) && onDrain.length <= 1;
    }
    if (el?.kind === "run_fitting") {
      if (el.host || el.ports.length !== 2) return false;
      const arrived: string = link.port;
      link = el.ports.find((p) => p.id !== arrived)?.link;
      continue;
    }
    if (el?.kind !== "run_segment") return false;
    piped += len3(sub3(el.end, el.start));
    if (piped > FIXTURE_DRAIN_MAX_MM) return false;
    link = el.links[link.port === "start" ? "end" : "start"];
  }
  return false;
}

/**
 * Propose cleanouts on the drains the selection is on. `roomIds` are the selected pieces (the proposer point's
 * "where"); pieces on different drain lines (a whole system's horizontal drains) each get their line proposed on.
 */
export function proposeCleanouts(model: Pick<ModelState, "elements" | "settings">, request: Pick<ProposerRequest, "roomIds" | "options">): CleanoutAnswer | { readonly refused: string } {
  const elements = model.elements;
  const units = unitSystemOf(model);
  const lines: Piece[][] = [];
  const onALine = new Set<string>();
  for (const id of request.roomIds) {
    if (onALine.has(id)) continue;
    const found = drainLine(elements, [id]);
    if (found.length === 0) continue;
    for (const p of found) onALine.add(p.seg.id);
    lines.push(found);
  }
  if (lines.length === 0) return { refused: "Select a level drain pipe to propose cleanouts on" };
  const projectSettings = projectPlumbingSettings(elements);
  const codeRules = resolvePlumbingCodeRulesFromEntry(projectSettings);
  const optSpacingFt = typeof request.options?.spacingFt === "number" && request.options.spacingFt > 0 ? request.options.spacingFt : undefined;
  const optBands = parseSpacingBands(request.options?.spacingBySize);
  const spacingOptions: CleanoutSpacingOptions =
    optSpacingFt !== undefined
      ? { spacingFt: optSpacingFt }
      : optBands !== undefined
        ? { spacingBySize: optBands }
        : projectSettings?.cleanoutSpacingFt !== undefined && !projectSettings?.codeRules?.cleanouts?.spacingBySize
          ? { spacingFt: codeRules.cleanouts.maxSpacingFt }
          : { spacingBySize: codeRules.cleanouts.spacingBySize };
  const maxTurnDeg = codeRules.cleanouts.maxDirectionChangeDeg;
  const nearExistingMm = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, codeRules.cleanouts.existingClearanceFt * FT);
  const notes: string[] = [];
  const raw: Array<{ piece: Piece; line: readonly Piece[]; fromHeadMm: number; spot: CleanoutSpot; reason: string }> = [];
  const name = (p: Piece) => runLabel(elements, p.seg);
  for (const line of lines) raw.push(...lineSpots(elements, line, { spacingOptions, maxTurnDeg, name, units }));
  return placeGhosts(model, raw, { nearExistingMm, notes, units, drains: lines.length, pieces: lines.reduce((n, l) => n + l.length, 0) });
}

/** The spots one drain line wants a cleanout at, upstream first. */
function lineSpots(
  elements: Elements,
  line: readonly Piece[],
  opts: { readonly spacingOptions: CleanoutSpacingOptions; readonly maxTurnDeg: number; readonly name: (p: Piece) => string; readonly units: UnitSystem },
): Array<{ piece: Piece; line: readonly Piece[]; fromHeadMm: number; spot: CleanoutSpot; reason: string }> {
  const { spacingOptions, maxTurnDeg, name, units } = opts;
  const raw: Array<{ piece: Piece; line: readonly Piece[]; fromHeadMm: number; spot: CleanoutSpot; reason: string }> = [];
  const lengths = line.map((p) => len3(sub3(p.seg.end, p.seg.start)));

  const first = line[0];
  // A fixture's own short drain has its trap for a way in: no cleanout at its upper end.
  if (first && !headServesFixture(elements, line)) raw.push({ piece: first, line, fromHeadMm: CLEAR_MM, spot: "upper_end", reason: `the upper end of the drain (${name(first)})` });
  let sinceMm = 0;
  let cumulativeTurnDeg = 0;
  line.forEach((p, i) => {
    const total = lengths[i] ?? 0;
    const pieceSpacingFt = cleanoutSpacingForSizeFt(nominalInOf(p.seg.size), spacingOptions);
    const pieceSpacingMm = pieceSpacingFt * FT;
    if (i > 0 && p.via?.kind === "run_fitting" && p.via.fittingType === "elbow") {
      const deg = p.via.angleDeg ?? 90;
      cumulativeTurnDeg += deg;
      if (cumulativeTurnDeg > maxTurnDeg + 1e-6) {
        const prev = line[i - 1];
        if (prev) {
          raw.push({
            piece: prev,
            line,
            fromHeadMm: (lengths[i - 1] ?? 0) - CLEAR_MM,
            spot: "direction_change",
            reason: `a ${Math.round(deg)}° change of direction`,
          });
        }
        cumulativeTurnDeg = 0;
      }
    }
    if (i > 0 && (isCleanoutPart(elements, p.via) || isCleanoutFitting(p.via))) {
      sinceMm = 0;
      cumulativeTurnDeg = 0;
    }
    let at = pieceSpacingMm - sinceMm;
    if (at < CLEAR_MM && sinceMm >= pieceSpacingMm - 1e-6) at = CLEAR_MM;
    let lastAt = -sinceMm;
    while (at < total) {
      raw.push({ piece: p, line, fromHeadMm: at, spot: "spacing", reason: `${lengthText(pieceSpacingMm, units)} along the drain since the last cleanout` });
      lastAt = at;
      at += pieceSpacingMm;
    }
    sinceMm = total - lastAt;
  });
  const last = line[line.length - 1];
  if (last) {
    const tailEnd = last.reversed ? "start" : "end";
    const link = last.seg.links[tailEnd];
    if (link && sewerConnectionOf(elements, link.elementId)) raw.push({ piece: last, line, fromHeadMm: (lengths[line.length - 1] ?? 0) - CLEAR_MM, spot: "sewer_connection", reason: "where the drain meets the sewer connection" });
  }
  return raw;
}

/** The spots as ghosts on their pipes: clamped to fit, skipping one that has a cleanout (or another ghost) beside it. */
function placeGhosts(
  model: Pick<ModelState, "elements" | "settings">,
  raw: ReadonlyArray<{ piece: Piece; line: readonly Piece[]; fromHeadMm: number; spot: CleanoutSpot; reason: string }>,
  opts: { readonly nearExistingMm: number; readonly notes: string[]; readonly units: UnitSystem; readonly drains: number; readonly pieces: number },
): CleanoutAnswer {
  const elements = model.elements;
  const { nearExistingMm, notes, units } = opts;
  const name = (p: Piece) => runLabel(elements, p.seg);
  const ghosts: CleanoutGhost[] = [];
  const ghostWorldPoints: RunPoint[] = [];
  const existing = new ModelCleanouts(elements, nearExistingMm);
  const anchorsByLine = new Map<readonly Piece[], readonly RunPoint[]>();
  for (const r of raw) {
    let anchors = anchorsByLine.get(r.line);
    if (!anchors) {
      anchors = connectedCleanoutAnchors(elements, r.line);
      anchorsByLine.set(r.line, anchors);
    }
    const seg = r.piece.seg;
    const total = len3(sub3(seg.end, seg.start));
    const type = cleanoutInlineType(nominalInOf(seg.size));
    if (!type) {
      notes.push("The starter in-line cleanout isn't in this model's add-ons");
      break;
    }
    const half = halfLength(type.definition);
    const min = model.settings.minStraightMm;
    const cut = straightPiece(elements, seg);
    const headRoom = Math.max(min, r.piece.reversed ? cut.cutEnd : cut.cutStart);
    const tailRoom = Math.max(min, r.piece.reversed ? cut.cutStart : cut.cutEnd);
    const ax = segmentAxis(seg);
    const lo = headRoom + half + 1;
    const hi = total - tailRoom - half - 1;
    // Clamp the spot onto the piece so the cleanout fits between its ends.
    const wanted = r.fromHeadMm + (r.spot === "upper_end" ? half : r.spot === "spacing" ? 0 : -half);
    const station = (lower: number, upper: number): number => {
      const fromHead = upper < lower ? Math.min(Math.max(wanted, 0), total) : Math.min(Math.max(wanted, lower), upper);
      return Math.round((r.piece.reversed ? total - fromHead : fromHead) * 1000) / 1000;
    };
    let atMm = station(lo, hi);
    let tooShort = hi < lo;
    // An open, unbranched uphill side can move. Only reserve the extra straight length when the kernel
    // actually needs it to isolate a pitched spool and leave connected ends or branches where they are.
    const uphill = ax.z < 0 ? "start" : "end";
    if (!tooShort && Math.abs(ax.z) > 1e-4 && Math.abs(ax.z) < 0.99 && (seg.links[uphill] || seg.branches.length > 0)) {
      const plan = insertPartOnRun(model, { runId: seg.id, atMm, partDefinitionId: type.typeId, partType: type.definition });
      if (isPackRefusal(plan) && plan.uphillSpoolTooShort) {
        const headIsUphill = uphill === (r.piece.reversed ? "end" : "start");
        const withRoom = headIsUphill ? { lo: lo + min, hi } : { lo, hi: hi - min };
        atMm = station(withRoom.lo, withRoom.hi);
        tooShort = withRoom.hi < withRoom.lo;
      }
    }
    const point = add3(seg.start, scale3(ax, atMm));
    const worldPoint = { x: point.x, y: point.y, z: levelElevationOf(elements, seg.levelId) + point.z };
    if (existing.near(worldPoint, nearExistingMm) || anchors.some((p) => nearCleanout(p, worldPoint, nearExistingMm))) continue;
    if (tooShort) {
      notes.push(`The ${lengthText(total, units)} ${name(r.piece)} is too short for a cleanout at ${r.reason}; put one on the pipe beside it`);
      continue;
    }
    const minGhostGap = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, 2 * half + 2 * min);
    if (ghosts.some((g) => g.segmentId === seg.id && Math.abs(g.atMm - atMm) < minGhostGap)) continue;
    if (ghostWorldPoints.some((gp) => len3(sub3(gp, worldPoint)) < minGhostGap)) continue;
    ghostWorldPoints.push(worldPoint);
    ghosts.push({
      key: `${seg.id}#${ghosts.length + 1}`,
      roomId: seg.id,
      segmentId: seg.id,
      atMm,
      spot: r.spot,
      typeId: type.typeId,
      partType: type.definition,
      levelId: seg.levelId,
      position: { x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 },
      heightMm: Math.round(point.z * 1000) / 1000,
      rotationDeg: Math.round((Math.atan2(ax.y, ax.x) * 180) / Math.PI * 1000) / 1000,
      reason: r.reason,
    });
  }
  const total = ghosts.length;
  const worded = ghosts.map((g, i) => ({ ...g, reason: `Cleanout ${i + 1} of ${total}: ${g.reason}` }));
  const where = opts.drains === 1 ? "this drain" : `these ${opts.drains} drains`;
  return {
    ghosts: worded,
    summary: total === 0 ? `No cleanout to add on ${where} (${opts.pieces} piece${opts.pieces === 1 ? "" : "s"})` : `${total} cleanout${total === 1 ? "" : "s"} proposed on ${where}`,
    passes: total === 0,
    notes,
  };
}

function halfLength(def: PartTypeDefinition): number {
  const w = def.typeValues.width;
  return typeof w === "number" ? w / 2 : 4 * IN;
}

function worldPtOf(elements: Elements, levelId: string, pt: RunPoint): RunPoint {
  return { x: pt.x, y: pt.y, z: levelElevationOf(elements, levelId) + pt.z };
}

function nearCleanout(point: RunPoint, worldPoint: RunPoint, nearMm: number): boolean {
  const d = sub3(point, worldPoint);
  return len3(d) < nearMm || (Math.hypot(d.x, d.y) < CLEANOUT_OVERLAP_CLEARANCE_MM && Math.abs(d.z) < 1500);
}

/** Freestanding/nearby cleanouts from the kind index, collected once per proposal or audit. */
class ModelCleanouts {
  private readonly cells = new Map<string, Array<{ readonly point: RunPoint; readonly systemId?: ElementId }>>();

  constructor(elements: Elements, private readonly cellMm: number) {
    for (const part of elementsOfKind(elements, "part")) {
      if (isCleanoutPart(elements, part)) this.add(worldPtOf(elements, part.levelId, { ...part.position, z: part.offsetMm }));
    }
    for (const fit of elementsOfKind(elements, "run_fitting")) {
      if (isCleanoutFitting(fit)) this.add(worldPtOf(elements, fit.levelId, fit.position), fit.systemId);
    }
  }

  private add(point: RunPoint, systemId?: ElementId): void {
    const key = `${Math.floor(point.x / this.cellMm)},${Math.floor(point.y / this.cellMm)}`;
    const entry = { point, systemId };
    const cell = this.cells.get(key);
    if (cell) cell.push(entry);
    else this.cells.set(key, [entry]);
  }

  near(point: RunPoint, nearMm: number, systemId?: ElementId): boolean {
    const col = Math.floor(point.x / this.cellMm);
    const row = Math.floor(point.y / this.cellMm);
    // The cell width is at least the largest search radius in this call, including the plan-overlap test.
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const cell = this.cells.get(`${col + dx},${row + dy}`);
        if (cell?.some((e) => (systemId === undefined || e.systemId === undefined || e.systemId === systemId) && nearCleanout(e.point, point, nearMm))) return true;
      }
    }
    return false;
  }
}

/**
 * Local anchors of existing cleanouts on or branched off `line`. The model index already
 * holds the cleanouts' own locations. A short riser stub or junction within 3 hops
 * also counts at the point where it joins the line.
 */
function connectedCleanoutAnchors(elements: Elements, line: readonly Piece[]): RunPoint[] {
  const out: RunPoint[] = [];
  const lineSegIds = new Set<string>(line.map((p) => p.seg.id));

  const searchBranchForCleanout = (startId: string, anchorWorld: RunPoint) => {
    const seen = new Set<string>([startId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];
    while (queue.length > 0) {
      const { id, depth } = queue.shift() as { id: string; depth: number };
      const cleanId = id.includes("#") ? id.slice(0, id.indexOf("#")) : id;
      const el = elements[cleanId];
      if (!el) continue;
      if (isCleanoutPart(elements, el) || isCleanoutFitting(el)) {
        out.push(anchorWorld);
        return;
      }
      if (depth >= 3) continue;
      for (const nb of runNeighbours(elements, id)) {
        const nbId = nb.includes("#") ? nb.slice(0, nb.indexOf("#")) : nb;
        if (seen.has(nb) || lineSegIds.has(nbId)) continue;
        seen.add(nb);
        queue.push({ id: nb, depth: depth + 1 });
      }
    }
  };

  for (const p of line) {
    for (const end of ["start", "end"] as const) {
      const link = p.seg.links[end];
      if (!link) continue;
      const anchor = worldPtOf(elements, p.seg.levelId, p.seg[end]);
      const el = elements[link.elementId];
      if (isCleanoutPart(elements, el) || isCleanoutFitting(el)) {
        out.push(anchor);
      } else if (el && !lineSegIds.has(el.id)) {
        searchBranchForCleanout(el.kind === "part" ? `${el.id}#${link.port}` : el.id, anchor);
      }
    }
    for (const bId of p.seg.branches ?? []) {
      const fit = elements[bId];
      if (fit?.kind !== "run_fitting") continue;
      const anchor = worldPtOf(elements, fit.levelId, fit.position);
      if (isCleanoutFitting(fit)) {
        out.push(anchor);
      } else {
        searchBranchForCleanout(fit.id, anchor);
      }
    }
  }
  return out;
}

/** The upright drain piece joined at `seg`'s `end`, directly or through a two-port fitting; null when it turns or ends there. */
function uprightPieceBeyond(elements: Elements, seg: RunSegment, end: "start" | "end"): { readonly seg: RunSegment; readonly arrived: "start" | "end" } | null {
  const link = seg.links[end];
  if (!link) return null;
  const el = elements[link.elementId];
  let to: { elementId: string; port: string } | undefined;
  if (el?.kind === "run_segment") to = link;
  else if (el?.kind === "run_fitting" && !el.host && el.ports.length === 2) to = el.ports.find((p) => p.id !== link.port)?.link;
  const next = to ? elements[to.elementId] : undefined;
  if (next?.kind !== "run_segment" || next.systemId !== seg.systemId || !upright(next) || (to?.port !== "start" && to?.port !== "end")) return null;
  return { seg: next, arrived: to.port };
}

/** The height (mm) of the stack `seg` is the lowest piece of: it and every upright piece joined above it. */
function stackHeightAbove(elements: Elements, seg: RunSegment, lowEnd: "start" | "end"): number {
  let height = 0;
  let cur = seg;
  let leave: "start" | "end" = lowEnd === "start" ? "end" : "start";
  const seen = new Set<string>();
  for (let guard = 0; guard < 1000 && !seen.has(cur.id); guard += 1) {
    seen.add(cur.id);
    height += Math.abs(cur.end.z - cur.start.z);
    const up = uprightPieceBeyond(elements, cur, leave);
    if (!up) break;
    cur = up.seg;
    leave = up.arrived === "start" ? "end" : "start";
  }
  return height;
}

export interface CleanoutMissingFinding {
  readonly reason: "stack_base" | "spacing" | "direction_change" | "building_exit";
  readonly elementId: ElementId;
  readonly message: string;
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  readonly levelId: ElementId;
}

/**
 * Audit a drainage system (`sanitary` or `grease_waste`) for missing required cleanouts
 * per IPC 708 (or project-configured `plumbing_settings.codeRules.cleanouts`):
 *  - Base of vertical drainage stacks (IPC 708.1.5)
 *  - Horizontal developed spacing exceeding configured limit (IPC 708.1, default 100 ft / 50 ft <= 3")
 *  - Cumulative horizontal direction changes > configured max angle (IPC 708.1.4, default 45°)
 *  - Building drain exit / sewer connection (IPC 708.1.2)
 */
export function missingCleanoutFindings(elements: Elements, systemId: ElementId, units: UnitSystem = DEFAULT_UNIT_SYSTEM): readonly CleanoutMissingFinding[] {
  const sys = elements[systemId];
  if (sys?.kind !== "mep_system" || (sys.systemKind !== "sanitary" && sys.systemKind !== "grease_waste")) return [];
  const settings = projectPlumbingSettings(elements);
  const rules = resolvePlumbingCodeRulesFromEntry(settings);
  const cr = rules.cleanouts;
  const code = rules.codeBasis;
  const spacingOptions: CleanoutSpacingOptions = { spacingBySize: cr.spacingBySize };
  const nearMm = Math.max(CLEANOUT_OVERLAP_CLEARANCE_MM, cr.existingClearanceFt * FT);
  const stackNearMm = Math.max(nearMm, 5 * FT);
  const exitNearMm = Math.max(nearMm, 10 * FT);

  const sysSegs = elementsOfKind(elements, "run_segment").filter((s) => s.domain === "pipe" && s.systemId === systemId);
  if (sysSegs.length === 0) return [];

  const existing = new ModelCleanouts(elements, exitNearMm);

  const findings: CleanoutMissingFinding[] = [];

  // 1. Base of each drainage stack (vertical leg >= 6 ft / 1800 mm turning into horizontal drainage)
  if (cr.requireAtStackBase) {
    const flaggedStacks = new Set<string>();
    for (const seg of sysSegs) {
      if (!upright(seg)) continue;
      const zStart = levelElevationOf(elements, seg.levelId) + seg.start.z;
      const zEnd = levelElevationOf(elements, seg.levelId) + seg.end.z;
      const lowEnd: "start" | "end" = zStart <= zEnd ? "start" : "end";
      // Only the lowest piece of a stack is its base (not a middle leg above another upright piece).
      if (uprightPieceBeyond(elements, seg, lowEnd)) continue;
      // A stack drawn in pieces (split at a floor, or continued from another route) is one stack: its height is all of them.
      if (stackHeightAbove(elements, seg, lowEnd) < 6 * FT) continue;
      const basePt = seg[lowEnd];
      const baseWorld = worldPtOf(elements, seg.levelId, basePt);
      const baseKey = `${Math.round(baseWorld.x / 100)},${Math.round(baseWorld.y / 100)},${Math.round(baseWorld.z / 100)}`;
      if (flaggedStacks.has(baseKey)) continue;
      if (!existing.near(baseWorld, stackNearMm, systemId)) {
        flaggedStacks.add(baseKey);
        findings.push({
          reason: "stack_base",
          elementId: seg.id,
          levelId: seg.levelId,
          at: basePt,
          message: `Base of drainage stack ${runLabel(elements, seg)} has no cleanout within ${lengthText(stackNearMm, units, { round: "down" })} (${code} / IPC 708.1.5)`,
        });
      }
    }
  }

  // 2, 3, 4. Walk each distinct horizontal drainage line for spacing, cumulative >45° turns, and building drain exit.
  const visitedSegs = new Set<string>();
  const horizSegs = sysSegs.filter((s) => !upright(s)).sort((a, b) => a.id.localeCompare(b.id));
  for (const seed of horizSegs) {
    if (visitedSegs.has(seed.id)) continue;
    const line = drainLine(elements, [seed.id]);
    if (line.length === 0) continue;
    for (const p of line) visitedSegs.add(p.seg.id);
    const anchors = connectedCleanoutAnchors(elements, line);
    const hasCleanoutNear = (point: RunPoint, distance: number) => existing.near(point, distance) || anchors.some((p) => nearCleanout(p, point, distance));

    let sinceMm = 0;
    let cumulativeTurnDeg = 0;
    for (let i = 0; i < line.length; i += 1) {
      const p = line[i] as Piece;
      const seg = p.seg;
      const totalMm = len3(sub3(seg.end, seg.start));
      const headEnd: "start" | "end" = p.reversed ? "end" : "start";
      const tailEnd: "start" | "end" = p.reversed ? "start" : "end";
      const headWorld = worldPtOf(elements, seg.levelId, seg[headEnd]);
      const midPt = add3(seg.start, scale3(segmentAxis(seg), totalMm / 2));
      const midWorld = worldPtOf(elements, seg.levelId, midPt);

      if (i > 0 && (isCleanoutPart(elements, p.via) || isCleanoutFitting(p.via))) {
        sinceMm = 0;
        cumulativeTurnDeg = 0;
      }

      // Check direction change between pieces
      if (i > 0 && p.via?.kind === "run_fitting" && p.via.fittingType === "elbow") {
        const deg = p.via.angleDeg ?? 90;
        cumulativeTurnDeg += deg;
        if (cumulativeTurnDeg > cr.maxDirectionChangeDeg + 1e-6) {
          const bendWorld = worldPtOf(elements, p.via.levelId, p.via.position);
          if (!hasCleanoutNear(bendWorld, nearMm)) {
            findings.push({
              reason: "direction_change",
              elementId: p.via.id,
              levelId: p.via.levelId,
              at: p.via.position,
              message: `Horizontal drain change of direction (${Math.round(cumulativeTurnDeg)}° cumulative > ${cr.maxDirectionChangeDeg}° limit) at ${runLabel(elements, seg)} has no cleanout (${code} / IPC 708.1.4)`,
            });
          }
          cumulativeTurnDeg = 0;
        }
      }

      // Check if an existing cleanout sits along this segment (resets spacing & turn counters)
      const hasCleanoutAlongSeg =
        hasCleanoutNear(headWorld, nearMm) ||
        hasCleanoutNear(midWorld, nearMm) ||
        (seg.branches ?? []).some((bId) => {
          const fit = elements[bId];
          return fit?.kind === "run_fitting" && isCleanoutFitting(fit);
        });
      if (hasCleanoutAlongSeg) {
        sinceMm = 0;
        cumulativeTurnDeg = 0;
      }

      const maxSpacingFt = cleanoutSpacingForSizeFt(nominalInOf(seg.size), spacingOptions);
      const maxSpacingMm = maxSpacingFt * FT;
      sinceMm += totalMm;
      if (sinceMm > maxSpacingMm + 1e-3) {
        const tailWorld = worldPtOf(elements, seg.levelId, seg[tailEnd]);
        if (!hasCleanoutNear(tailWorld, nearMm)) {
          findings.push({
            reason: "spacing",
            elementId: seg.id,
            levelId: seg.levelId,
            at: midPt,
            message: `Horizontal drain ${runLabel(elements, seg)} runs ${lengthText(sinceMm, units)} without a cleanout (max ${lengthText(maxSpacingMm, units)} for ${Math.round(nominalInOf(seg.size) * 100) / 100}" drain; ${code} / IPC 708.1)`,
          });
        }
        sinceMm = 0;
      }

      // Check building drain exit / sewer connection at tail of last piece
      if (cr.requireAtBuildingExit && i === line.length - 1) {
        const tailLink = seg.links[tailEnd];
        if (tailLink && sewerConnectionOf(elements, tailLink.elementId)) {
          const tailWorld = worldPtOf(elements, seg.levelId, seg[tailEnd]);
          if (!hasCleanoutNear(tailWorld, exitNearMm)) {
            findings.push({
              reason: "building_exit",
              elementId: seg.id,
              levelId: seg.levelId,
              at: seg[tailEnd],
              message: `Building drain exit at ${runLabel(elements, seg)} entering sewer connection lacks a cleanout within ${lengthText(exitNearMm, units, { round: "down" })} (${code} / IPC 708.1.2)`,
            });
          }
        }
      }
    }
  }

  return findings;
}

/**
 * Approve: the kept ghosts put on their pipes in one edit (one undo step).
 * Cleanouts on the same pipe go in from its far end back, so each cut lands
 * on the piece that still holds its spot. Returns why not, in words.
 */
export function acceptCleanoutsCommand(model: ModelState, ghosts: readonly CleanoutGhost[], options: { readonly idPrefix?: string } = {}): Command | string {
  if (ghosts.length === 0) return "Nothing to place: no proposed cleanout was kept.";
  const ordered = [...ghosts].sort((a, b) => (a.segmentId === b.segmentId ? b.atMm - a.atMm : a.segmentId.localeCompare(b.segmentId)));
  const steps: EditBatchCommand["commands"] = [];
  const prefix = options.idPrefix ?? "co";
  // Each cleanout is planned on the pipe as the ones before it left it (a cut moves the next spot's piece).
  let working = model;
  for (const g of ordered) {
    const pinned = working.elements[g.typeId]?.kind === "part_type";
    const plan = insertPartOnRun(working, { runId: g.segmentId, atMm: g.atMm, partDefinitionId: g.typeId, ...(pinned ? {} : { partType: g.partType }), idPrefix: `${prefix}-${g.segmentId}-${Math.round(g.atMm)}` });
    if (isPackRefusal(plan)) return plan.refused;
    for (const c of plan) {
      const run = executeCommand(working, c);
      if (!run.ok) return run.error.message;
      working = run.model;
      if (c.type === "batch_edits") steps.push(...c.commands);
    }
  }
  return { type: "batch_edits", label: `Place ${ghosts.length} cleanout${ghosts.length === 1 ? "" : "s"} on the drain`, commands: steps };
}

/** Why Propose cleanouts can't run on this selection, in words; null when it is on a level drain. */
export function cleanoutProposalBlocked(model: Pick<ModelState, "elements">, selectedIds: readonly string[]): string | null {
  return drainLine(model.elements, selectedIds).length > 0 ? null : CLEANOUT_PROPOSAL_WORDS.selectDrain;
}

/** Plumbing's cleanout proposer on the generic proposer point; Approve goes through `acceptCleanoutsCommand`, not the generic device placement. */
export const CLEANOUT_PROPOSER: ProposerDef = {
  id: CLEANOUT_PROPOSER_ID,
  label: "Cleanouts",
  hosts: "drain pipes",
  propose: (model, request) => proposeCleanouts(model, request),
  acceptAt: () => null,
};
