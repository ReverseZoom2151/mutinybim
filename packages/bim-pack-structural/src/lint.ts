import type { BimElement, ModelState } from "@permitzip/bim-kernel/types";
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { frameSupportsOf } from "./frame";
import { supportBearings } from "./load-path";
import { beamsUnderPost, nameOf } from "./member-checks";

/**
 * `struct.footing_unsupported`: a column that bears on nothing (no footing
 * under its base and no column whose top meets it), so its load reaches no
 * foundation. One that stands on a beam is a warning naming the beam (#1513):
 * the gravity load path does not carry its load into that beam yet, so the
 * beam's reactions and the footings beyond it leave that load out. Findings
 * have the same shape as bim-lint's `Finding`, so the lint point can carry the
 * rule unchanged once it is open to packs.
 */

export const FOOTING_UNSUPPORTED_RULE_ID = "struct.footing_unsupported";
export const FOOTING_UNSUPPORTED_RULE_VERSION = 2;

export interface StructFinding {
  readonly id: string;
  readonly rule: string;
  readonly severity: "error" | "warning" | "info";
  readonly elementIds: readonly string[];
  readonly at: { readonly level: string; readonly x_ft: number; readonly y_ft: number; readonly z_ft: number };
  /** Plain words, at most 160 characters. */
  readonly message: string;
  readonly fix?: { readonly tool: string; readonly hint: string };
}

const FT = 304.8;

/** A beam a column stands on. */
interface BeamBelow {
  readonly id: string;
  readonly name: string;
}

const short = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/**
 * The finding for one column, or null when it bears on a footing or a column
 * below. `beamsBelow` finds the beams it stands on, asked only for a column
 * that bears on neither; without it beams are not looked for (the rule looks).
 */
export function footingUnsupported(model: ModelState, el: BimElement, beamsBelow?: () => readonly BeamBelow[]): StructFinding | null {
  if (el.kind !== "column") return null;
  const supports = frameSupportsOf(model);
  const column = supports.columnById.get(el.id);
  if (!column || supportBearings(supports).get(column.id)) return null;
  const level = model.elements[column.levelId];
  const levelName = level?.kind === "level" ? level.name : column.levelId;
  const at = { level: levelName, x_ft: column.position.x / FT, y_ft: column.position.y / FT, z_ft: column.baseZMm / FT };
  const beams = beamsBelow?.() ?? [];
  if (beams.length > 0) {
    const names = beams.length > 2 ? `${beams.length} beams` : beams.map((b) => short(b.name, 30)).join(" and ");
    return {
      id: `${FOOTING_UNSUPPORTED_RULE_ID}:${[column.id, ...beams.map((b) => b.id)].join(",")}`,
      rule: FOOTING_UNSUPPORTED_RULE_ID,
      severity: "warning",
      elementIds: [column.id, ...beams.map((b) => b.id)],
      at,
      message: `${short(column.label, 30)} stands on ${names}, but the load path does not yet carry its load into ${beams.length > 1 ? "them" : "that beam"}`,
      fix: { tool: "bim_run_script", hint: "Add this column's load to the beam's design yourself, or stand it on a column or footing" },
    };
  }
  return {
    id: `${FOOTING_UNSUPPORTED_RULE_ID}:${column.id}`,
    rule: FOOTING_UNSUPPORTED_RULE_ID,
    severity: "error",
    elementIds: [column.id],
    at,
    message: `${column.label} has no footing below it, so its load reaches no foundation`.slice(0, 160),
    fix: { tool: "bim_place", hint: "Place a pad footing under the column, or stand it on a column or beam that carries it" },
  };
}

/** The rule on one column: the finding above, with the beams under it read from the check's own solids and index. */
export function runFootingUnsupported(ctx: RuleContext, el: BimElement): void {
  const f = footingUnsupported(ctx.model, el, () => {
    const post = frameSupportsOf(ctx.model).columnById.get(el.id);
    return post ? beamsUnderPost(ctx, post).map((id) => ({ id, name: nameOf(ctx, id) })) : [];
  });
  if (f) ctx.emit({ rule: f.rule, severity: f.severity, elementIds: f.elementIds, at: f.at, message: f.message, ...(f.fix ? { fix: f.fix } : {}) });
}

/** Every column with no footing or column below it in a model, whether or not it stands on a beam. */
export function footingUnsupportedAll(model: ModelState): StructFinding[] {
  const out: StructFinding[] = [];
  for (const c of frameSupportsOf(model).columns) {
    const el = model.elements[c.id];
    const f = el ? footingUnsupported(model, el) : null;
    if (f) out.push(f);
  }
  return out;
}
