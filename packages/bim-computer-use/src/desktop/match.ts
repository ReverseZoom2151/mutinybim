// SPDX-License-Identifier: Apache-2.0
//
// Pure matchers over desktop rules (#3509). A driver supplies the facts; these decide before anything is read or
// sent. Matching uses the resolved process image and the window class only, never a title or a name the caller
// passed. Anything that cannot be resolved is refused, and the refused set wins over the allowed-apps list.

import { type Evidence } from "../evidence";
import { refuse, type Refusal } from "../refusal";
import { NEVER_SENDABLE, type DesktopRules, type Platform, type RefusedCategory } from "./rules";

export interface WindowOwner {
  /** The owning process's resolved image, read from the OS. */
  readonly image: Evidence<string>;
  readonly windowClass: Evidence<string>;
}

export interface WindowFacts extends WindowOwner {
  /** The owner chain, nearest first: the windows and processes that own or host this one. */
  readonly owners: Evidence<readonly WindowOwner[]>;
  /** Kept for the trace only. Never matched: a title can name any app. */
  readonly title?: string;
}

export type ScreenState = "unlocked" | "locked" | "secure_desktop";

/** `unresolved` means the process or class could not be read, so the window is refused without a look. */
export type TargetCategory = RefusedCategory | "unresolved";

export interface TargetRefusal extends Refusal {
  readonly category?: TargetCategory;
}

export type TargetDecision = { readonly ok: true; readonly image: string } | TargetRefusal;

/**
 * The file name of a resolved image path, in lower case. Case is folded on every platform, Linux included: folding
 * can only make the refused set match more, never less.
 */
export function imageName(platform: Platform, image: string): string {
  return (image.split(platform === "windows" ? /[\\/]/ : /\//).pop() ?? "").toLowerCase();
}

const sameClass = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function refusedCategory(rules: DesktopRules, image: string, windowClass: string | undefined): RefusedCategory | undefined {
  const name = imageName(rules.platform, image);
  const hit = rules.refusedTargets.find((entry) =>
    (entry.image !== undefined && imageName(rules.platform, entry.image) === name)
    || (entry.windowClass !== undefined && windowClass !== undefined && sameClass(entry.windowClass, windowClass)));
  return hit?.category;
}

const targetRefusal = (category: TargetCategory, detail: string): TargetRefusal => ({ ...refuse("refused_target", detail), category });

/** Checks one window and its owner chain against the refused set only. */
export function checkRefusedWindow(rules: DesktopRules, window: WindowFacts): { ok: true; image: string } | TargetRefusal {
  if (window.image.state !== "known") return targetRefusal("unresolved", "the window's process could not be resolved");
  if (window.windowClass.state === "unknown") return targetRefusal("unresolved", "the window's class could not be read");
  if (window.owners.state === "unknown") return targetRefusal("unresolved", "the window's owners could not be read");
  const chain: WindowOwner[] = [window, ...(window.owners.state === "known" ? window.owners.value : [])];
  for (const [depth, link] of chain.entries()) {
    if (link.image.state !== "known") return targetRefusal("unresolved", "a process in the window's owner chain could not be resolved");
    if (link.windowClass.state === "unknown") return targetRefusal("unresolved", "a window class in the owner chain could not be read");
    const category = refusedCategory(rules, link.image.value, link.windowClass.state === "known" ? link.windowClass.value : undefined);
    if (category) return targetRefusal(category, depth === 0 ? `the window is in the refused set (${category})` : `the window is owned by a refused ${category}`);
  }
  return { ok: true, image: imageName(rules.platform, window.image.value) };
}

export interface DesktopTargetRequest {
  readonly screen: Evidence<ScreenState>;
  readonly window: WindowFacts;
  /** Image names the person allowed for this session. The refused set always wins over it. */
  readonly allowedApps: readonly string[];
}

/** The check before every look or action in desktop mode. Run it again on every look. */
export function checkDesktopTarget(rules: DesktopRules, request: DesktopTargetRequest): TargetDecision {
  const screen = request.screen;
  if (screen.state !== "known") return refuse("evidence_unknown", "whether the screen is locked could not be read");
  if (screen.value !== "unlocked") return refuse("screen_locked", screen.value === "locked" ? "the screen is locked" : "the secure desktop is showing");
  const refused = checkRefusedWindow(rules, request.window);
  if (!refused.ok) return refused;
  const allowed = new Set(request.allowedApps.map((app) => imageName(rules.platform, app)));
  if (!allowed.has(refused.image)) return refuse("app_not_allowed", "the window's app is not on the allowed list");
  return refused;
}

export interface MarkedWindow {
  readonly window: WindowFacts;
  readonly decision: TargetDecision;
}

/** The root window list, each window marked, so the agent can see why it cannot act on a refused one. */
export function markRootWindows(rules: DesktopRules, screen: Evidence<ScreenState>, windows: readonly WindowFacts[], allowedApps: readonly string[]): MarkedWindow[] {
  return windows.map((window) => ({ window, decision: checkDesktopTarget(rules, { screen, window, allowedApps }) }));
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", altgr: "alt", shift: "shift",
  meta: "meta", win: "meta", windows: "meta", super: "meta", cmd: "meta", command: "meta", os: "meta",
};
const KEY_ALIASES: Readonly<Record<string, string>> = { esc: "escape", del: "delete", return: "enter", " ": "space", spacebar: "space", arrowup: "up", arrowdown: "down" };

interface Chord {
  readonly modifiers: ReadonlySet<string>;
  readonly key: string | undefined;
}

function parseChord(keys: unknown): Chord | undefined {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 5) return undefined;
  const modifiers = new Set<string>();
  let key: string | undefined;
  for (const raw of keys) {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 32) return undefined;
    const lower = raw.toLowerCase();
    const modifier = MODIFIER_ALIASES[lower];
    if (modifier) { modifiers.add(modifier); continue; }
    if (key !== undefined) return undefined;
    key = KEY_ALIASES[lower] ?? lower;
  }
  return { modifiers, key };
}

/** True when `chord` holds every modifier of `blocked` and, if `blocked` names a key, the same key. */
const contains = (chord: Chord, blocked: Chord) => [...blocked.modifiers].every((m) => chord.modifiers.has(m)) && (blocked.key === undefined || blocked.key === chord.key);

export type ChordDecision = { readonly ok: true } | Refusal;

/** Checks a key chord before anything is sent. There is no override. */
export function checkChord(rules: DesktopRules, keys: unknown): ChordDecision {
  const chord = parseChord(keys);
  if (!chord) return refuse("shortcut_refused", "a chord is up to five names: modifiers and at most one key");
  for (const never of NEVER_SENDABLE) {
    const blocked = parseChord(never);
    if (blocked && contains(chord, blocked)) return refuse("shortcut_refused", "this chord can never be sent");
  }
  for (const entry of rules.blockedChords) {
    const blocked = parseChord(entry.keys);
    // A malformed entry cannot pass the schema; if one ever did, refuse rather than skip it.
    if (!blocked) return refuse("shortcut_refused", "a blocked-chord entry could not be read");
    if (contains(chord, blocked)) return refuse("shortcut_refused", `the chord holds the system chord ${entry.keys.join("+")}`);
  }
  return { ok: true };
}

/** Checks a close before it is sent. Protected processes match by exact image name only. */
export function checkClose(rules: DesktopRules, image: Evidence<string>): { ok: true } | Refusal {
  if (image.state !== "known") return refuse("evidence_unknown", "the process to close could not be resolved");
  const name = imageName(rules.platform, image.value);
  if (rules.protectedProcesses.some((entry) => imageName(rules.platform, entry.image) === name)) return refuse("protected_process", "the process is session-critical");
  return { ok: true };
}
