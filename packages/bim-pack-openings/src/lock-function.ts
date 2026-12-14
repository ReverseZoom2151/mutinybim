/**
 * Idea 354 (first step): a door's lock function as typed data, compared with the room uses on either side of it.
 *
 * The door field "Lock function (Openings)" is one of five functions. The comparison comes from a lock-function table
 * the designer saves in the model (`openings.lock_function_table`): rows of a space use (the use's id or its name, as
 * the Spaces panel pins it) and a lock function that use expects. A use may have several rows, one per function it
 * accepts. The add-on ships no table and expects nothing of its own: a room name never changes a lock function, and
 * a use the table doesn't name has no expectation.
 *
 * A mismatch is a question for the designer (an owner decision), never a pass or a fail: the rule says what the table
 * expects and asks whether the door is meant to differ.
 */
import { catalogElementId, elementTypeValue, hostLineOf, pinnedUse, spaceAt, type BimElement, type CatalogEntryTypeRow, type ElementId, type Space, type Vec2 } from "@permitzip/bim-kernel";
import { lookupTableProblems, lookupTableSchema } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { LOCK_FUNCTION_KEY, LOCK_TABLE_FUNCTION_COLUMN, LOCK_TABLE_PREFIX, LOCK_TABLE_SLOT, LOCK_TABLE_TYPE, LOCK_TABLE_USE_COLUMN } from "./ids";
import { pickTable, type TablePick } from "./table-pick";
import { missingColumns, oneOfProblem } from "./units";

export const LOCK_FUNCTIONS = ["PASSAGE", "PRIVACY", "STOREROOM", "ENTRANCE", "CLASSROOM"] as const;
export type LockFunction = (typeof LOCK_FUNCTIONS)[number];

/** The first row whose space use isn't text with a letter in it, as a problem; null when every row's is. */
function useProblem(columns: readonly { key: string }[], rows: readonly (readonly unknown[])[]): string | null {
  const ci = columns.findIndex((c) => c.key === LOCK_TABLE_USE_COLUMN);
  if (ci < 0) return null;
  const ri = rows.findIndex((r) => typeof r[ci] !== "string" || (r[ci] as string).trim() === "");
  return ri < 0 ? null : `column ${LOCK_TABLE_USE_COLUMN}, row ${ri + 1}: the space use must be a use's id or name`;
}

export const LOCK_TABLE_SCHEMA = lookupTableSchema
  .extend({
    type: z.literal(LOCK_TABLE_TYPE),
    id: z.string().trim().min(1).max(80),
    slot: z.literal(LOCK_TABLE_SLOT),
    scope: z.enum(["project", "firm"]).default("project"),
  })
  .strict()
  .superRefine((t, ctx) => {
    for (const message of lookupTableProblems(t)) ctx.addIssue({ code: "custom", message });
    for (const message of missingColumns(t.columns, [LOCK_TABLE_USE_COLUMN, LOCK_TABLE_FUNCTION_COLUMN])) ctx.addIssue({ code: "custom", message });
    const cells = [useProblem(t.columns, t.rows), oneOfProblem(t.columns, t.rows, LOCK_TABLE_FUNCTION_COLUMN, LOCK_FUNCTIONS, `the lock function must be one of ${LOCK_FUNCTIONS.join(", ")}`)];
    for (const message of cells) if (message !== null) ctx.addIssue({ code: "custom", message });
  });

export type LockTableEntry = z.infer<typeof LOCK_TABLE_SCHEMA>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "openings.lock_function_table": LockTableEntry;
  }
}

export const LOCK_TABLE_ROW: CatalogEntryTypeRow = {
  type: LOCK_TABLE_TYPE,
  idPrefix: LOCK_TABLE_PREFIX,
  label: "Lock-function table",
  schema: LOCK_TABLE_SCHEMA,
  nameOf: (entry) => {
    const v = Reflect.get(entry, "id");
    return typeof v === "string" ? v : "";
  },
};

type Elements = Readonly<Record<string, BimElement>>;

export type LockFunctionState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly fn: LockFunction };

/** The door's lock function (its own value, else its type's). */
export function lockFunctionOf(elements: Elements, door: BimElement): LockFunctionState {
  const v = elementTypeValue(elements, door, LOCK_FUNCTION_KEY);
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  const t = typeof v === "string" ? v.trim().toUpperCase() : "";
  return (LOCK_FUNCTIONS as readonly string[]).includes(t) ? { s: "ok", fn: t as LockFunction } : { s: "bad", raw: String(v) };
}

const pickCache = new WeakMap<Elements, TablePick<LockTableEntry>>();

/** The one lock-function table that applies at the current stage, as the rating and exit tables pick theirs. */
export function lockTable(elements: Elements): TablePick<LockTableEntry> {
  return pickTable(elements, LOCK_TABLE_TYPE, LOCK_TABLE_SCHEMA, pickCache);
}

/** How far past each face of the wall the door looks for the space it opens into, mm. A probe, not a code value. */
const PROBE_MM = 300;

function levelIdOf(el: BimElement): ElementId | null {
  const own: unknown = Reflect.get(el, "levelId");
  if (typeof own === "string" && own !== "") return own as ElementId;
  const placement: unknown = Reflect.get(el, "placement");
  const id: unknown = placement && typeof placement === "object" ? Reflect.get(placement, "levelId") : undefined;
  return typeof id === "string" && id !== "" ? (id as ElementId) : null;
}

/** The spaces on the two faces of the door's wall, by the space that holds a point just past each face; each once. */
export function spacesBeside(elements: Elements, door: BimElement & { readonly hostId: string; readonly position: Vec2 }): readonly Space[] {
  const host = elements[door.hostId];
  const line = host ? hostLineOf(host, elements) : null;
  // A hosted door is on its wall's level: the wall's own level id, else its placement's.
  const levelId = host ? levelIdOf(host) : null;
  if (!line || !levelId) return [];
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len === 0) return [];
  const n = { x: -(line.end.y - line.start.y) / len, y: (line.end.x - line.start.x) / len };
  const reach = line.widthMm / 2 + PROBE_MM;
  const out = new Map<string, Space>();
  for (const side of [1, -1]) {
    const s = spaceAt(elements, levelId, { x: door.position.x + n.x * side * reach, y: door.position.y + n.y * side * reach });
    if (s) out.set(s.id, s);
  }
  return [...out.values()];
}

/** The functions the table's rows give a space's pinned use (matched by its id or its name, case and end spaces ignored); empty when the table names neither. */
export function expectedFunctions(table: LockTableEntry, space: Space): readonly LockFunction[] {
  const use = pinnedUse(space);
  if (!use) return [];
  const keys = new Set([use.useId, use.name].map((k) => k.trim().toLowerCase()));
  const ui = table.columns.findIndex((c) => c.key === LOCK_TABLE_USE_COLUMN);
  const fi = table.columns.findIndex((c) => c.key === LOCK_TABLE_FUNCTION_COLUMN);
  if (ui < 0 || fi < 0) return [];
  const out = new Set<LockFunction>();
  for (const row of table.rows) {
    const u = row[ui];
    const f = row[fi];
    if (typeof u === "string" && keys.has(u.trim().toLowerCase()) && (LOCK_FUNCTIONS as readonly unknown[]).includes(f)) out.add(f as LockFunction);
  }
  return LOCK_FUNCTIONS.filter((f) => out.has(f));
}

/** The table record's element id, for a finding to name the table it compared with. */
export const lockTableRecordId = (id: string): string => catalogElementId(LOCK_TABLE_TYPE, id);
