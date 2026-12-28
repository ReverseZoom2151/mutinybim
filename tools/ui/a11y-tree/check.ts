/**
 * Checks a saved accessibility tree offline (#3524), so an unnamed control is caught before anyone
 * opens a browser. A computer-use agent and a screen reader both find controls by role and name;
 * a button with no name sends both of them back to guessing from pixels.
 *
 * The tree is what Chrome's DevTools protocol returns from `Accessibility.getFullAXTree`, saved as
 * JSON by `capture.ts`. It is data from outside this code, so it is checked against a schema where
 * it comes in, and a file that cannot be read is reported as unreadable, never as clean.
 *
 * Fails on: an actionable node with no name, an empty tree, and a tree that was cut short.
 * Warns on: siblings with the same role and name, and toggles that do not say whether they are on.
 */
import * as z from "zod";

/** One property of a node, as Chrome reports it: `{ name: "checked", value: { type, value } }`. */
export interface AxProperty {
  readonly name: string;
  readonly value?: { readonly type?: string; readonly value?: unknown };
}

/** One node of the tree. Only the fields the checks read are listed; the rest are kept as they are. */
export interface AxNode {
  readonly nodeId: string;
  readonly ignored?: boolean;
  readonly role?: { readonly type?: string; readonly value?: unknown };
  readonly name?: { readonly type?: string; readonly value?: unknown };
  readonly properties?: readonly AxProperty[];
  readonly parentId?: string;
  readonly childIds?: readonly string[];
}

/** A saved tree: the nodes, and what the capture knew about them. */
export interface SavedTree {
  /** Which fixed screen this is, such as `plan`. Missing for a raw protocol answer. */
  readonly screen?: string;
  /** How many nodes the capture wrote. A file with fewer was cut short. */
  readonly nodeCount?: number;
  readonly nodes: readonly AxNode[];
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
const treeSchema: z.ZodType<SavedTree> = z.looseObject({
  screen: z.string().optional(),
  nodeCount: z.number().int().nonnegative().optional(),
  nodes: z.array(nodeSchema),
});

/** Reads a saved tree's text. Returns the reason it cannot be read instead of an empty tree. */
export function readTree(text: string, file: string): { ok: true; tree: SavedTree } | { ok: false; reason: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `${file} is not JSON: ${(error as Error).message}` };
  }
  const parsed = treeSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, reason: `${file} is not a saved accessibility tree: ${first ? `${first.path.join(".") || "(top)"} ${first.message}` : "unknown shape"}` };
  }
  return { ok: true, tree: parsed.data };
}

/**
 * Roles a person or an agent acts on. Chrome reports ARIA roles, plus a few of its own for native
 * controls (`ComboBoxSelect` for a `<select>`, `ToggleButton` for a button with `aria-pressed`).
 */
export const ACTIONABLE_ROLES: ReadonlySet<string> = new Set([
  "button", "togglebutton", "popupbutton", "link", "checkbox", "radio", "switch", "tab", "menuitem",
  "menuitemcheckbox", "menuitemradio", "option", "listbox", "listboxoption", "combobox", "comboboxselect",
  "comboboxmenubutton", "textbox", "textfield", "searchbox", "slider", "spinbutton", "treeitem",
  "colorwell", "date", "datetime", "inputtime",
]);

/** Toggles: each must say whether it is on, or an agent cannot tell what a click will do. */
export const TOGGLE_ROLES: ReadonlySet<string> = new Set(["togglebutton", "checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"]);

export type Severity = "fail" | "warn";

export interface Finding {
  readonly severity: Severity;
  readonly rule: "unnamed-control" | "empty-tree" | "invalid-tree" | "cut-short" | "duplicate-name" | "toggle-without-state";
  readonly screen: string;
  /** The node's role, lower case, or empty for a whole-tree finding. */
  readonly role: string;
  /** The nearest ancestor with a name, as `role "name"`, so the control is easy to find. */
  readonly near: string;
  readonly message: string;
}

const text = (value: { readonly value?: unknown } | undefined) => (typeof value?.value === "string" ? value.value.trim() : "");
const roleOf = (node: AxNode) => text(node.role).toLowerCase();
const property = (node: AxNode, name: string) => node.properties?.find((p) => p.name === name)?.value?.value;

/** Verify links before dropping ignored nodes. A broken capture must not become a clean compact tree. */
export function treeProblem(nodes: readonly AxNode[]): { rule: "invalid-tree" | "cut-short"; message: string } | null {
  const invalid = (message: string) => ({ rule: "invalid-tree" as const, message });
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  if (byId.size !== nodes.length || byId.has("")) return invalid("Every node needs a unique, nonempty id.");
  const roots = nodes.filter(n => n.parentId === undefined);
  const missing = new Set<string>();
  for (const node of nodes) {
    for (const id of node.childIds ?? []) if (!byId.has(id)) missing.add(id);
    if (node.parentId !== undefined && !byId.has(node.parentId)) missing.add(node.parentId);
  }
  if (missing.size > 0) {
    return { rule: "cut-short", message: `${missing.size} node${missing.size === 1 ? " is" : "s are"} named as a parent or child but not in the file, such as ${[...missing].slice(0, 3).join(", ")}.` };
  }
  if (roots.length !== 1) return invalid("A tree needs exactly one root.");
  const seen = new Set<string>();
  const remaining = [...roots];
  while (remaining.length) {
    const node = remaining.pop()!;
    if (seen.has(node.nodeId)) return invalid("A node is linked more than once.");
    seen.add(node.nodeId);
    if (!node.ignored && !roleOf(node)) return invalid("A visible node has no role.");
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (!child || child.parentId !== node.nodeId) return invalid("Parent and child links disagree.");
      remaining.push(child);
    }
  }
  return seen.size === nodes.length ? null : invalid("The tree contains disconnected nodes.");
}

/** Checks one saved tree. `screen` names it in every finding when the file does not say. */
export function checkTree(tree: SavedTree, screen = tree.screen ?? "unnamed screen"): Finding[] {
  const findings: Finding[] = [];
  const byId = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const whole = (rule: Finding["rule"], message: string) => findings.push({ severity: "fail", rule, screen, role: "", near: "", message });

  if (tree.nodeCount !== undefined && tree.nodeCount !== tree.nodes.length) {
    whole("cut-short", `The capture wrote ${tree.nodeCount} nodes but the file holds ${tree.nodes.length}.`);
  }
  if (tree.nodes.length) {
    const problem = treeProblem(tree.nodes);
    if (problem) {
      whole(problem.rule, problem.message);
      return findings;
    }
  }
  const shown = tree.nodes.filter((node) => !node.ignored && roleOf(node) !== "rootwebarea" && roleOf(node) !== "none");
  if (shown.length === 0) {
    whole("empty-tree", "The tree has no visible nodes: the page had not drawn, or the capture missed it.");
    return findings;
  }

  /** The nearest ancestor that has a name, skipping ignored nodes. */
  const nearestNamed = (node: AxNode): string => {
    const seen = new Set<string>();
    for (let id = node.parentId; id !== undefined && !seen.has(id); id = byId.get(id)?.parentId) {
      seen.add(id);
      const up = byId.get(id);
      if (up && !up.ignored && text(up.name)) return `${roleOf(up)} "${text(up.name)}"`;
    }
    return "the page";
  };

  for (const node of shown) {
    const role = roleOf(node);
    if (!ACTIONABLE_ROLES.has(role)) continue;
    if (!text(node.name)) {
      findings.push({ severity: "fail", rule: "unnamed-control", screen, role, near: nearestNamed(node), message: `A ${role} has no name.` });
    }
    if (TOGGLE_ROLES.has(role) && property(node, "checked") === undefined && property(node, "pressed") === undefined) {
      findings.push({ severity: "warn", rule: "toggle-without-state", screen, role, near: nearestNamed(node), message: `The ${role} ${text(node.name) ? `"${text(node.name)}" ` : ""}does not say whether it is on.` });
    }
  }

  // Siblings as a person sees them: ignored wrappers are see-through, so their children count as the parent's.
  const visibleChildren = (node: AxNode, depth = 0): AxNode[] => (node.childIds ?? []).flatMap((id) => {
    const child = byId.get(id);
    if (!child || depth > 64) return [];
    return child.ignored ? visibleChildren(child, depth + 1) : [child];
  });
  for (const parent of tree.nodes) {
    if (parent.ignored) continue;
    const counts = new Map<string, number>();
    for (const child of visibleChildren(parent)) {
      const role = roleOf(child), name = text(child.name);
      if (!ACTIONABLE_ROLES.has(role) || !name) continue;
      const key = `${role}\u0000${name}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      if (count < 2) continue;
      const [role = "", name = ""] = key.split("\u0000");
      const near = text(parent.name) ? `${roleOf(parent)} "${text(parent.name)}"` : nearestNamed(parent);
      findings.push({ severity: "warn", rule: "duplicate-name", screen, role, near, message: `${count} ${role}s side by side are all called "${name}".` });
    }
  }
  return findings;
}

/** One line per finding, the screen first, so a list of them sorts by screen. */
export function formatFinding(finding: Finding): string {
  const where = finding.role ? ` (${finding.role}, inside ${finding.near})` : "";
  return `${finding.severity === "fail" ? "FAIL" : "warn"} ${finding.screen}: ${finding.message}${where} [${finding.rule}]`;
}

/** Exit codes: 0 clean (warnings allowed), 1 findings that fail, 2 a file could not be read. */
export function exitCode(findings: readonly Finding[], unreadable: number): 0 | 1 | 2 {
  if (unreadable > 0) return 2;
  return findings.some((finding) => finding.severity === "fail") ? 1 : 0;
}
