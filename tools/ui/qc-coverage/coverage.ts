/**
 * Says what a visual QC run did not look at (#3523), so an empty findings list cannot be read as
 * "all clear" when it only means "not looked at".
 *
 * A run is a list of looks, in the order taken. Each look is one moment of the page: its theme and
 * width, the screenshot saved then (or none), the accessibility tree read then (Chrome's
 * `Accessibility.getFullAXTree` nodes), where the tree walk stopped, and the page's scroll areas.
 * From those this file works out, for each top-level region of the screen (the header, a toolbar,
 * the main area, each side panel, a dialog or menu, a new window):
 *
 * - `seen`: captured and checked in every look where it was there;
 * - `partly_seen`: captured, but a scroll area shows only some of its rows, the tree walk stopped
 *   inside it, or it was collapsed;
 * - `not_seen`: it appeared (in a tree read with no screenshot, or as a new window) and no capture
 *   holds it.
 *
 * Checks that could not run are listed with the reason, and an absence check ("no X here") that
 * passed on a region not fully seen becomes `unknown`, never a pass.
 *
 * The run record is data from outside this code (a browser wrote it), so it is checked against a
 * schema where it comes in, and a record that cannot be read is reported as unreadable, never as
 * fully covered.
 */
import * as z from "zod";

/** One node of a saved accessibility tree. Only the fields read here are listed; the rest are kept. */
export interface AxNode {
  readonly nodeId: string;
  readonly ignored?: boolean;
  readonly role?: { readonly type?: string; readonly value?: unknown };
  readonly name?: { readonly type?: string; readonly value?: unknown };
  readonly properties?: readonly { readonly name: string; readonly value?: { readonly type?: string; readonly value?: unknown } }[];
  readonly parentId?: string;
  readonly childIds?: readonly string[];
}

/** The tree read during one look, and where the walk stopped short. */
export interface LookTree {
  readonly nodes: readonly AxNode[];
  /** The most nodes the walker would read. A tree this size or larger may have been cut anywhere. */
  readonly nodeLimit?: number;
  /** Nodes whose children the walker did not read, for example past its depth or size limit. */
  readonly notWalked?: readonly string[];
}

/**
 * A scrolling area on the page, measured in the browser. `region` is the key of the top-level region
 * it sits in (see `regionKey`), worked out in the page the same way as from the tree.
 */
export interface ScrollArea {
  readonly region: string;
  /** What the area is, such as `list "Sheets"`, for the report. */
  readonly label: string;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  /** Set when the area also scrolls sideways. */
  readonly scrollWidth?: number;
  readonly clientWidth?: number;
  /** Rows the list says it has (`aria-rowcount`, `aria-setsize` or the rows drawn), when known. */
  readonly rows?: number;
  /** Rows wholly or partly inside the visible part of the area. */
  readonly rowsSeen?: number;
}

export interface Look {
  /** Names the look in the report, such as `dark 1024`. */
  readonly id: string;
  readonly theme: string;
  readonly width: number;
  /** The saved screenshot's capture id, or null when this look saved none (a tree read only). */
  readonly screenshot: string | null;
  readonly tree: LookTree;
  readonly scrollAreas?: readonly ScrollArea[];
}

/** A browser window or tab that was open during the run. */
export interface RunWindow {
  readonly title: string;
  readonly url?: string;
  /** Whether any look captured this window. */
  readonly captured: boolean;
}

/** A check the runner meant to run on one look. */
export interface CheckRun {
  readonly check: string;
  readonly look: string;
  readonly ran: boolean;
  /** Why it did not run. Filled in when the look has no screenshot and none is given. */
  readonly reason?: string;
}

export interface QcRun {
  readonly sheet?: string;
  readonly looks: readonly Look[];
  readonly windows?: readonly RunWindow[];
  readonly checks?: readonly CheckRun[];
}

const valueSchema = z.looseObject({ type: z.string().optional(), value: z.unknown().optional() });
const nodeSchema: z.ZodType<AxNode> = z.looseObject({
  nodeId: z.string(),
  ignored: z.boolean().optional(),
  role: valueSchema.optional(),
  name: valueSchema.optional(),
  properties: z.array(z.looseObject({ name: z.string(), value: valueSchema.optional() })).optional(),
  parentId: z.string().optional(),
  childIds: z.array(z.string()).optional(),
});
const scrollAreaSchema: z.ZodType<ScrollArea> = z.looseObject({
  region: z.string(),
  label: z.string(),
  scrollHeight: z.number().nonnegative(),
  clientHeight: z.number().nonnegative(),
  scrollWidth: z.number().nonnegative().optional(),
  clientWidth: z.number().nonnegative().optional(),
  rows: z.number().int().nonnegative().optional(),
  rowsSeen: z.number().int().nonnegative().optional(),
});
const lookSchema: z.ZodType<Look> = z.looseObject({
  id: z.string(),
  theme: z.string(),
  width: z.number().positive(),
  screenshot: z.string().nullable(),
  tree: z.looseObject({
    nodes: z.array(nodeSchema),
    nodeLimit: z.number().int().positive().optional(),
    notWalked: z.array(z.string()).optional(),
  }),
  scrollAreas: z.array(scrollAreaSchema).optional(),
});
const runSchema: z.ZodType<QcRun> = z.looseObject({
  sheet: z.string().optional(),
  looks: z.array(lookSchema),
  windows: z.array(z.looseObject({ title: z.string(), url: z.string().optional(), captured: z.boolean() })).optional(),
  checks: z.array(z.looseObject({ check: z.string(), look: z.string(), ran: z.boolean(), reason: z.string().optional() })).optional(),
});

/** Reads a run record's text. Returns why it cannot be read instead of an empty run. */
export function readRun(text: string, file: string): { ok: true; run: QcRun } | { ok: false; reason: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `${file} is not JSON: ${(error as Error).message}` };
  }
  const parsed = runSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, reason: `${file} is not a QC run record: ${first ? `${first.path.join(".") || "(top)"} ${first.message}` : "unknown shape"}` };
  }
  return { ok: true, run: parsed.data };
}

/** Roles that make a top-level region when no region holds them. */
export const LANDMARK_ROLES: ReadonlySet<string> = new Set([
  "banner", "navigation", "main", "complementary", "contentinfo", "search", "toolbar", "menubar", "region", "form",
]);
/** Roles that open over the page: always their own region, wherever they sit in the tree. */
export const OVERLAY_ROLES: ReadonlySet<string> = new Set(["dialog", "alertdialog", "menu", "tooltip"]);

const text = (value: { readonly value?: unknown } | undefined) => (typeof value?.value === "string" ? value.value.trim() : "");
const roleOf = (node: AxNode) => text(node.role).toLowerCase();
const property = (node: AxNode, name: string) => node.properties?.find((p) => p.name === name)?.value?.value;

/** A region's key: its role and name, such as `complementary "Browser"`. The page script uses the same form. */
export function regionKey(role: string, name: string): string {
  return name ? `${role} "${name}"` : role;
}

/**
 * Page-level landmarks. Editors often wrap their panels in `main`, so a named panel, toolbar or
 * section inside one of these is its own region, not part of the page-level one.
 */
export const PAGE_LEVEL_ROLES: ReadonlySet<string> = new Set(["banner", "main", "contentinfo"]);

/** Whether a node starts a top-level region, given the role of the region that holds it, if any. */
export function startsRegion(role: string, name: string, holder: string | undefined): boolean {
  if (OVERLAY_ROLES.has(role)) return true;
  if (!LANDMARK_ROLES.has(role)) return false;
  // A section or form counts only when it has a name, as screen readers treat them.
  if ((role === "region" || role === "form") && name === "") return false;
  if (holder === undefined) return true;
  return PAGE_LEVEL_ROLES.has(holder) && !PAGE_LEVEL_ROLES.has(role) && name !== "";
}

/** Where the page has no region of its own, its nodes belong here. */
export const OUTSIDE = "page outside any region";

interface RegionInLook {
  readonly key: string;
  readonly reasons: string[];
}

/** Finds the top-level regions in one look's tree and why each was not fully seen. */
export function regionsOf(look: Look): Map<string, RegionInLook> {
  const nodes = look.tree.nodes;
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const regions = new Map<string, RegionInLook>();
  const owner = new Map<string, string>();
  const used = new Map<string, number>();
  const add = (key: string) => {
    let found = regions.get(key);
    if (!found) regions.set(key, (found = { key, reasons: [] }));
    return found;
  };

  // Walk from each root so a region found higher up holds the regions below it (except overlays).
  const roots = nodes.filter((node) => node.parentId === undefined || !byId.has(node.parentId));
  const seenIds = new Set<string>();
  const walk = (start: AxNode, startRegion: string | undefined) => {
    const stack: { node: AxNode; region: string | undefined; holder: string | undefined }[] = [{ node: start, region: startRegion, holder: undefined }];
    while (stack.length > 0) {
      const { node, region: above, holder: aboveRole } = stack.pop()!;
      if (seenIds.has(node.nodeId)) continue;
      seenIds.add(node.nodeId);
      let region = above, holder = aboveRole;
      if (!node.ignored && startsRegion(roleOf(node), text(node.name), aboveRole)) {
        holder = roleOf(node);
        // Two regions with the same role and name in one look are told apart by order.
        const base = regionKey(roleOf(node), text(node.name));
        const count = (used.get(base) ?? 0) + 1;
        used.set(base, count);
        const key = count === 1 ? base : `${base} #${count}`;
        region = key;
        const entry = add(key);
        if (property(node, "expanded") === false) entry.reasons.push("collapsed");
      }
      owner.set(node.nodeId, region ?? OUTSIDE);
      for (const id of [...(node.childIds ?? [])].reverse()) {
        const child = byId.get(id);
        if (child) stack.push({ node: child, region, holder });
      }
    }
  };
  for (const root of roots) walk(root, undefined);

  // Children named but not in the file: the walk stopped there.
  const missingBy = new Map<string, number>();
  for (const node of nodes) {
    const missing = (node.childIds ?? []).filter((id) => !byId.has(id)).length;
    if (missing > 0) {
      const key = owner.get(node.nodeId) ?? OUTSIDE;
      missingBy.set(key, (missingBy.get(key) ?? 0) + missing);
    }
  }
  for (const [key, count] of missingBy) add(key).reasons.push(`subtree not walked: ${count} node${count === 1 ? "" : "s"} missing`);
  const stoppedBy = new Map<string, number>();
  for (const id of look.tree.notWalked ?? []) {
    const key = owner.get(id) ?? OUTSIDE;
    stoppedBy.set(key, (stoppedBy.get(key) ?? 0) + 1);
  }
  for (const [key, count] of stoppedBy) add(key).reasons.push(`subtree not walked below ${count} node${count === 1 ? "" : "s"}`);
  if (look.tree.nodeLimit !== undefined && nodes.length >= look.tree.nodeLimit && (look.tree.notWalked?.length ?? 0) === 0) {
    // The walker hit its limit and did not say where: any region may be cut.
    for (const entry of regions.values()) entry.reasons.push(`tree stopped at its ${look.tree.nodeLimit} node limit`);
  }

  for (const area of look.scrollAreas ?? []) {
    const entry = add(area.region);
    if (area.rows !== undefined && area.rowsSeen !== undefined) {
      if (area.rowsSeen < area.rows) entry.reasons.push(`${area.label}: ${area.rows} rows, ${area.rowsSeen} seen`);
    } else if (area.scrollHeight > area.clientHeight + 1) {
      const share = area.scrollHeight > 0 ? Math.floor((area.clientHeight / area.scrollHeight) * 100) : 0;
      entry.reasons.push(`${area.label}: scrolls, ${share}% of its height seen`);
    }
    if (area.scrollWidth !== undefined && area.clientWidth !== undefined && area.scrollWidth > area.clientWidth + 1) {
      const share = Math.floor((area.clientWidth / area.scrollWidth) * 100);
      entry.reasons.push(`${area.label}: scrolls sideways, ${share}% of its width seen`);
    }
  }
  return regions;
}

export type CoverageStatus = "seen" | "partly_seen" | "not_seen";

export interface RegionCoverage {
  readonly region: string;
  readonly status: CoverageStatus;
  /** Looks with a screenshot that held this region. */
  readonly captured: readonly string[];
  /** Why it is not `seen`, each prefixed with the look, such as `dark 1024: list "Sheets": 240 rows, 40 seen`. */
  readonly reasons: readonly string[];
}

export interface Coverage {
  readonly regions: readonly RegionCoverage[];
  /** Checks that did not run, each with its reason, such as `contrast not checked: no screenshot at 1024 px (dark)`. */
  readonly notRun: readonly string[];
  readonly fullyChecked: number;
  readonly total: number;
  readonly summary: string;
}

/**
 * Works out the coverage of a run. A region is `seen` only when every captured look that held it saw
 * all of it, so "seen in light" does not hide "cut short in dark".
 */
export function computeCoverage(run: QcRun): Coverage {
  const order: string[] = [];
  const captured = new Map<string, string[]>();
  const reasons = new Map<string, string[]>();
  const appeared = new Map<string, string[]>();
  const note = (map: Map<string, string[]>, key: string, value: string) => {
    if (!order.includes(key)) order.push(key);
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
  };

  for (const look of run.looks) {
    for (const region of regionsOf(look).values()) {
      if (look.screenshot === null) {
        note(appeared, region.key, look.id);
        continue;
      }
      note(captured, region.key, look.id);
      for (const reason of region.reasons) note(reasons, region.key, `${look.id}: ${reason}`);
    }
  }
  for (const window of run.windows ?? []) {
    if (!window.captured) note(appeared, regionKey("window", window.title), "opened during the run");
  }

  const regions: RegionCoverage[] = order.map((region) => {
    const where = captured.get(region) ?? [];
    if (where.length === 0) {
      const when = appeared.get(region) ?? [];
      return { region, status: "not_seen", captured: [], reasons: [`appeared (${[...new Set(when)].join(", ")}) and no capture holds it`] };
    }
    const why = reasons.get(region) ?? [];
    return { region, status: why.length > 0 ? "partly_seen" : "seen", captured: where, reasons: why };
  });

  const byId = new Map(run.looks.map((look) => [look.id, look]));
  const notRun = (run.checks ?? []).filter((check) => !check.ran).map((check) => {
    const look = byId.get(check.look);
    const reason = check.reason
      ?? (look === undefined ? `no look called "${check.look}"` : look.screenshot === null ? `no screenshot at ${look.width} px (${look.theme})` : "no reason given");
    return `${check.check} not checked: ${reason}`;
  });

  const fullyChecked = regions.filter((r) => r.status === "seen").length;
  const partly = regions.filter((r) => r.status === "partly_seen").length;
  const unseen = regions.length - fullyChecked - partly;
  const parts = [`${fullyChecked} of ${regions.length} region${regions.length === 1 ? "" : "s"} fully checked`];
  if (partly > 0) parts.push(`${partly} partly seen`);
  if (unseen > 0) parts.push(`${unseen} not seen`);
  if (notRun.length > 0) parts.push(`${notRun.length} check${notRun.length === 1 ? "" : "s"} not run`);
  if (regions.length === 0) parts.push("nothing was looked at");
  return { regions, notRun, fullyChecked, total: regions.length, summary: `Coverage: ${parts.join("; ")}.` };
}

/** A check's result, as the QC report lists it. */
export interface CheckResult {
  readonly check: string;
  /** `absence` checks pass when they find nothing, so they need the whole region seen. */
  readonly kind: "absence" | "presence" | "measure";
  /** The region checked, or none for the whole page. */
  readonly region?: string;
  readonly result: "pass" | "fail" | "unknown";
  readonly message?: string;
}

/**
 * An absence check that passed on a region not fully seen becomes `unknown`: finding nothing in part
 * of a list says nothing about the rest. Failures stay failures; a whole-page absence check is
 * `unknown` when any region is not fully seen.
 */
export function gradeByCoverage(results: readonly CheckResult[], coverage: Coverage): CheckResult[] {
  const status = new Map(coverage.regions.map((r) => [r.region, r.status]));
  const anyGap = coverage.regions.some((r) => r.status !== "seen");
  return results.map((result) => {
    if (result.kind !== "absence" || result.result !== "pass") return result;
    const region = result.region;
    const gap = region === undefined ? anyGap : status.get(region) !== "seen";
    if (!gap) return result;
    const where = region === undefined ? "parts of the page were not fully seen" : `${region} was ${status.get(region)?.replace("_", " ") ?? "not seen"}`;
    return { ...result, result: "unknown", message: `${result.message ? `${result.message} ` : ""}Unknown: ${where}.` };
  });
}

/** Adds the coverage next to the findings of a QC report, keeping everything else as it is. */
export function withCoverage<T extends object>(report: T, coverage: Coverage): T & { coverage: Coverage } {
  return { ...report, coverage };
}

/** One line per region that is not fully seen, then the checks that did not run. */
export function formatCoverage(coverage: Coverage): string[] {
  const lines = [coverage.summary];
  for (const region of coverage.regions) {
    if (region.status === "seen") continue;
    lines.push(`${region.status === "not_seen" ? "not seen" : "partly seen"} ${region.region}: ${region.reasons.join("; ")}`);
  }
  lines.push(...coverage.notRun);
  return lines;
}
