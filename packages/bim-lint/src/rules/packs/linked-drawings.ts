import { allUnderlays, checkUnderlayAlignment, fineLengthText, isCalibrated, lengthText, unitSystemOf, type DrawingUnderlay, type UnderlayAlignmentItem, type UnderlayAlignmentReport } from "@permitzip/bim-kernel";
import { clip, compass, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Coordination against linked discipline drawings (DWG, DXF, vector PDF
 * underlays): a wall or column that sits off the line the drawing shows for
 * it. The measurement is the Spaces panel's Check alignment
 * (`checkUnderlayAlignment`, its default 50 mm tolerance and 600 mm search),
 * so the panel and Manage › Coordination agree. Only "shifted" counts: an
 * element the drawing doesn't show ("unmatched") is not a finding. A plan
 * drawing linked on a level is compared with that level's elements only (the
 * check's plane band would otherwise reach the floor above), and beams are
 * left out: a plan draws them dashed or not at all, and their width is a
 * guess, so a beam over a wall reads as off the wall's face.
 *
 * The finding names the element and the drawing, and its subject is the
 * drawing's revision (its file or content digest, else a fingerprint of its
 * linework), so an acceptance covers that revision only and the finding
 * comes back when a new revision is linked.
 */

const KINDS = ["wall", "column"] as const;

/** Underlays the check can read: calibrated, visible, with linework. */
function checkable(elements: RuleContext["model"]["elements"]): DrawingUnderlay[] {
  return allUnderlays(elements).filter((u) => isCalibrated(u) && u.vectors !== undefined && u.hidden !== true);
}

const fingerprints = new WeakMap<object, string>();

/** The drawing revision a finding is about: the original file digest or content digest when the host recorded one, else a hash of its linework. */
function revisionOf(u: DrawingUnderlay): string {
  const page = u.source.page ? `#p${u.source.page}` : "";
  // The original file's bytes name the revision best; else the host's content digest.
  const digest = u.source.sourceFileDigest ?? u.source.sourceDigest;
  if (digest) return `${u.source.ref}${page}@${digest}`;
  const vectors = u.vectors;
  if (!vectors) return `${u.source.ref}${page}`;
  let hash = fingerprints.get(vectors);
  if (hash === undefined) {
    let h = 2166136261;
    const mix = (n: number) => {
      const s = String(n);
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      h ^= 44;
      h = Math.imul(h, 16777619);
    };
    for (const seg of vectors.segments) for (const n of seg) mix(n);
    hash = `lines-${vectors.segments.length}-${(h >>> 0).toString(16)}`;
    fingerprints.set(vectors, hash);
  }
  return `${u.source.ref}${page}@${hash}`;
}

interface DrawingCheck {
  readonly underlay: DrawingUnderlay;
  /** A plan linked on a level: the level's name, whose elements alone it is compared with. Null for a section or elevation. */
  readonly levelName: string | null;
  readonly shifted: ReadonlyMap<string, UnderlayAlignmentItem>;
}

const checks = new WeakMap<RuleContext, readonly DrawingCheck[]>();

/** One alignment check per drawing per lint run, over the kinds this rule lints. */
function drawingChecks(ctx: RuleContext): readonly DrawingCheck[] {
  const known = checks.get(ctx);
  if (known) return known;
  const out: DrawingCheck[] = [];
  for (const underlay of checkable(ctx.model.elements)) {
    let report: UnderlayAlignmentReport;
    try {
      report = checkUnderlayAlignment(ctx.model, underlay.id, { kinds: KINDS });
    } catch {
      // Its host plane is gone or no layer is visible: nothing to compare against.
      continue;
    }
    const shifted = new Map<string, UnderlayAlignmentItem>();
    for (const item of report.items) if (item.status === "shifted" && item.offsetMm !== null) shifted.set(item.elementId, item);
    const level = report.hostKind === "level" ? ctx.model.elements[underlay.levelId] : undefined;
    out.push({ underlay, levelName: level?.kind === "level" ? level.name : null, shifted });
  }
  checks.set(ctx, out);
  return out;
}

export const linkedDrawingRules: readonly RuleDef[] = [
  {
    id: "off-linked-drawing",
    version: 1,
    pack: "coordination",
    severity: "warning",
    title: "A wall or column off the line a linked CAD or PDF drawing shows for it",
    scope: "element",
    kinds: [...KINDS],
    reads: ["drawing_underlay"],
    available: (a) => (checkable(a.model.elements).length > 0 ? null : "No scaled CAD or vector PDF drawing is linked"),
    run: (ctx, el) => {
      const units = unitSystemOf(ctx.model);
      for (const { underlay, levelName, shifted } of drawingChecks(ctx)) {
        const item = shifted.get(el.id);
        if (!item || item.offsetMm === null) continue;
        if (levelName !== null && ctx.levelNameOf(el) !== levelName) continue;
        const name = ctx.name(el.id);
        const box = ctx.body(el.id)?.box;
        const delta = item.deltaMm;
        const way = delta ? compass(delta.x, delta.y) : "here";
        const move = delta ? Math.hypot(delta.x, delta.y, delta.z) : item.offsetMm;
        const layer = item.nearestLayer ? ` (${item.nearestLayer})` : "";
        ctx.emit({
          rule: "off-linked-drawing",
          severity: "warning",
          elementIds: [el.id, underlay.id],
          subject: `drawing:${revisionOf(underlay)}`,
          at: box
            ? { level: ctx.levelNameOf(el), x_ft: feet((box.min.x + box.max.x) / 2), y_ft: feet((box.min.y + box.max.y) / 2), z_ft: feet((box.min.z + box.max.z) / 2) }
            : { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 },
          message: clip(`${name} is ${fineLengthText(item.offsetMm, units)} off ${underlay.source.name}${layer}`),
          fix: {
            tool: "bim_move_elements",
            hint: clip(`move ${name} ${lengthText(move, units)}${way === "here" ? "" : ` ${way}`} onto the drawing's line, or accept it with a reason if the drawing is wrong`, 120),
          },
        });
      }
    },
  },
];
