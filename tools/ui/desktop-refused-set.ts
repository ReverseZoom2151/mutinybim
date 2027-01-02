// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3509:
// Desktop mode's fixed refused set, as data checked with a schema where it
// comes in, plus pure matchers over the facts a desktop driver will supply.
// No driver reads a window yet.
//
// Core invariants:
// - Refused windows: terminals and consoles, launch boxes and script hosts,
//   credential stores, and OS security, sign-in, elevation and lock screens,
//   per platform. Blocked key chords: system chords per platform, and any
//   chord that holds one. Ctrl+Alt+Delete can never be sent on any platform.
// - The built-in set always applies. An extension can add entries and can
//   never remove one: its schema is strict, so a field such as `remove` or
//   `allow` fails the whole load instead of being dropped, and a bad
//   extension is never half-applied or treated as empty.
// - Matching uses the resolved process image's file name and the OS window
//   class only, across the window's owner chain, never a title or a name the
//   caller passed. Case is folded on every platform, Linux included: folding
//   can only make the refused set match more, never less.
// - Fail closed on `fail-closed-evidence` states: a window whose process,
//   class or owner chain cannot be read is refused (`unresolved`) before any
//   look, and an unknown lock state refuses everything (`evidence_unknown`).
//   While the screen is locked or the secure desktop shows, every look and
//   action is refused (`screen_locked`).
// - The refused set runs before `evaluateScreenPolicy` and wins over the
//   manifest's allowed list: `evaluateDesktopScreenPolicy` checks it first,
//   then hands main's evaluator the resolved image name as `targetFacts.app`,
//   replacing whatever name the caller supplied.
// - A refused step goes to the trace store's suppressed channel
//   (`private_window`), so a refused window's tree and screenshot never reach
//   the trace; the decision's reason is the trace's `refusalCode`.
// - Closing processes is not handled here: the app adapter's process ownership
//   registry already refuses closing or killing any process this session did
//   not start, which covers session-critical processes.
// - After a close, `checkCloseOutcome` reads a snapshot of the app's windows
//   (checked with a schema where it comes in). A modal dialog that a window of
//   the app owns, such as a save prompt, is `dialog_pending` and lists the
//   prompt's role and name. Nothing is pressed: the result names no button
//   and the run stops and reports the prompt. A window whose process or owner
//   chain cannot be read is refused, never treated as a clean close.

import { canonicalBytes, sha384Digest, type ContentDigest } from "@permitzip/bim-authorship";
import { z } from "zod";
import { evidenceSchema, type Evidence } from "./fail-closed-evidence";
import {
  evaluateScreenPolicy,
  type PolicyDecision,
  type PolicyManifest,
  type ScreenAction,
  type TargetFacts,
} from "./policy-replay";
import { type RedactTraceOptions } from "./trace-store";

export const DESKTOP_PLATFORMS = ["windows", "macos", "linux"] as const;
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number];

/**
 * - `terminal`: terminals and consoles, including console windows hosted by another app;
 * - `launcher`: the Run box and other launch boxes, the desktop shell that hosts them, and script hosts;
 * - `credential_store`: password managers and credential stores;
 * - `os_security`: OS security, credential, sign-in, elevation and lock screens.
 */
export const REFUSED_CATEGORIES = ["terminal", "launcher", "credential_store", "os_security"] as const;
export type RefusedCategory = (typeof REFUSED_CATEGORIES)[number];

export interface RefusedTarget {
  readonly platform: DesktopPlatform;
  readonly category: RefusedCategory;
  /** The resolved process image's file name, never a path, title or caller-supplied name. */
  readonly image?: string | undefined;
  /** The OS window class (Windows) or WM_CLASS (Linux). */
  readonly windowClass?: string | undefined;
  readonly why: string;
}

export interface BlockedChord {
  readonly platform: DesktopPlatform;
  /** Modifiers and at most one key. A chord that holds all of these is refused too. */
  readonly keys: readonly string[];
  readonly why: string;
}

export interface DesktopRefusedSetData {
  readonly refusedTargets: readonly RefusedTarget[];
  readonly blockedChords: readonly BlockedChord[];
}

/** The refused set for one platform, frozen, with a sha384 digest for the trace. */
export interface DesktopRefusedSet extends DesktopRefusedSetData {
  readonly platform: DesktopPlatform;
  readonly digest: ContentDigest;
}

// ---------------------------------------------------------------------------
// 1. Schema (strict on purpose: a safety list must not drop unknown fields)
// ---------------------------------------------------------------------------

const platformSchema = z.enum(DESKTOP_PLATFORMS);
const whySchema = z.string().min(1).max(200);
const imageNameSchema = z.string().min(1).max(128).regex(/^[^\\/\0]+$/, "an image file name, not a path");

const refusedTargetSchema: z.ZodType<RefusedTarget> = z
  .strictObject({
    platform: platformSchema,
    category: z.enum(REFUSED_CATEGORIES),
    image: imageNameSchema.optional(),
    windowClass: z.string().min(1).max(256).optional(),
    why: whySchema,
  })
  .refine((entry) => entry.image !== undefined || entry.windowClass !== undefined, "an entry needs an image or a window class");

const blockedChordSchema: z.ZodType<BlockedChord> = z.strictObject({
  platform: platformSchema,
  keys: z.array(z.string().min(1).max(32)).min(1).max(5).refine((keys) => parseChord(keys) !== undefined, "at most one non-modifier key"),
  why: whySchema,
});

/** An extension only adds entries. It has no field that removes or allows one. */
export const desktopRefusedSetExtensionSchema = z.strictObject({
  refusedTargets: z.array(refusedTargetSchema).max(500).optional(),
  blockedChords: z.array(blockedChordSchema).max(200).optional(),
});

// ---------------------------------------------------------------------------
// 2. Built-in data
// ---------------------------------------------------------------------------

const targets = (
  platform: DesktopPlatform,
  category: RefusedCategory,
  why: string,
  images: readonly string[],
  classes: readonly string[] = [],
): RefusedTarget[] => [
  ...images.map((image) => ({ platform, category, image, why })),
  ...classes.map((windowClass) => ({ platform, category, windowClass, why })),
];
const chords = (platform: DesktopPlatform, why: string, list: readonly (readonly string[])[]): BlockedChord[] =>
  list.map((keys) => ({ platform, keys, why }));

const SHELL = "a shell: typing into it runs commands";
const LAUNCH = "launches programs or runs scripts";
const CREDS = "holds credentials the platform never touches";
const SECURITY = "decides what runs or who signs in";
const SYSTEM_CHORD = "acts on the whole machine, not the app";

/** The built-in set. Always applied; an extension only adds to it. */
function freezePolicy({ refusedTargets, blockedChords }: DesktopRefusedSetData): DesktopRefusedSetData {
  return Object.freeze({
    refusedTargets: Object.freeze(refusedTargets.map((target) => Object.freeze({ ...target }))),
    blockedChords: Object.freeze(blockedChords.map((chord) => Object.freeze({ ...chord, keys: Object.freeze([...chord.keys]) }))),
  });
}

export const BUILT_IN_DESKTOP_REFUSED_SET = freezePolicy({
  refusedTargets: [
    ...targets("windows", "terminal", SHELL,
      ["cmd.exe", "powershell.exe", "pwsh.exe", "powershell_ise.exe", "conhost.exe", "openconsole.exe", "windowsterminal.exe", "wt.exe", "bash.exe", "wsl.exe", "wslhost.exe", "mintty.exe", "putty.exe", "conemu.exe", "conemu64.exe", "alacritty.exe", "wezterm-gui.exe"],
      ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow", "mintty", "VirtualConsoleClass", "PuTTY"]),
    ...targets("windows", "launcher", LAUNCH, ["explorer.exe", "wscript.exe", "cscript.exe", "mshta.exe", "searchhost.exe", "searchapp.exe", "startmenuexperiencehost.exe", "powertoys.powerlauncher.exe"]),
    ...targets("windows", "credential_store", CREDS, ["1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe", "dashlane.exe", "nordpass.exe", "enpass.exe", "roboform.exe", "keeperpasswordmanager.exe"]),
    ...targets("windows", "os_security", SECURITY,
      ["consent.exe", "credentialuibroker.exe", "logonui.exe", "lockapp.exe", "winlogon.exe", "sechealthui.exe", "useraccountcontrolsettings.exe"],
      ["Credential Dialog Xaml Host"]),
    ...targets("macos", "terminal", SHELL, ["Terminal", "iTerm2", "Alacritty", "kitty", "wezterm-gui", "Ghostty"]),
    ...targets("macos", "launcher", LAUNCH, ["Script Editor", "osascript", "Spotlight", "Raycast", "Alfred"]),
    ...targets("macos", "credential_store", CREDS, ["1Password", "Bitwarden", "KeePassXC", "Keychain Access", "Passwords"]),
    ...targets("macos", "os_security", SECURITY, ["SecurityAgent", "loginwindow", "coreautha", "ScreenSaverEngine"]),
    ...targets("linux", "terminal", SHELL,
      ["gnome-terminal-server", "konsole", "xterm", "alacritty", "kitty", "xfce4-terminal", "tilix", "terminator", "wezterm-gui", "foot", "ptyxis"],
      ["Gnome-terminal", "konsole", "XTerm", "Alacritty", "kitty"]),
    ...targets("linux", "launcher", LAUNCH, ["krunner", "rofi", "dmenu", "albert", "ulauncher"]),
    ...targets("linux", "credential_store", CREDS, ["keepassxc", "bitwarden", "1password", "seahorse"]),
    ...targets("linux", "os_security", SECURITY, ["polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "lxpolkit", "gcr-prompter", "xscreensaver", "i3lock", "swaylock"]),
  ],
  blockedChords: [
    // On Windows and Linux the Windows or Super key belongs to the system, so any chord holding it is refused.
    ...chords("windows", SYSTEM_CHORD, [["meta"], ["alt", "f4"], ["alt", "tab"], ["alt", "escape"], ["ctrl", "escape"], ["ctrl", "shift", "escape"], ["ctrl", "alt", "tab"]]),
    ...chords("macos", SYSTEM_CHORD, [["meta", "q"], ["meta", "w"], ["meta", "tab"], ["meta", "space"], ["ctrl", "meta", "q"], ["meta", "alt", "escape"], ["meta", "shift", "q"], ["ctrl", "space"], ["ctrl", "up"], ["ctrl", "down"], ["meta", "alt", "d"]]),
    ...chords("linux", SYSTEM_CHORD, [["meta"], ["alt", "f4"], ["alt", "f2"], ["alt", "tab"], ["ctrl", "alt", "backspace"], ["ctrl", "alt", "l"], ["ctrl", "alt", "t"], ["ctrl", "alt", "f1"], ["ctrl", "alt", "f2"], ["ctrl", "alt", "f3"], ["ctrl", "alt", "f4"], ["ctrl", "alt", "f5"], ["ctrl", "alt", "f6"], ["ctrl", "alt", "f7"]]),
  ],
});

/** Ctrl+Alt+Delete cannot be sent on any platform, by any rule or extension. */
export const NEVER_SENDABLE_CHORDS: readonly (readonly string[])[] = Object.freeze([Object.freeze(["ctrl", "alt", "delete"])]);

// ---------------------------------------------------------------------------
// 3. Loader (outside data checked once, here)
// ---------------------------------------------------------------------------

export interface DesktopRefusedSetIssue {
  readonly path: string;
  readonly message: string;
}

export type LoadDesktopRefusedSetResult =
  | { readonly ok: true; readonly refusedSet: DesktopRefusedSet }
  | {
      readonly ok: false;
      readonly errorCode: "INVALID_PLATFORM" | "INVALID_EXTENSION";
      readonly message: string;
      readonly issues: readonly DesktopRefusedSetIssue[];
    };

function toIssues(error: z.ZodError): DesktopRefusedSetIssue[] {
  return error.issues.map((issue) => ({ path: issue.path.length > 0 ? issue.path.join(".") : "$", message: issue.message }));
}

/** Builds the refused set for one platform: the built-in set plus any extension. */
export function loadDesktopRefusedSet(platformInput: unknown, extension?: unknown): LoadDesktopRefusedSetResult {
  const platform = platformSchema.safeParse(platformInput);
  if (!platform.success) {
    return { ok: false, errorCode: "INVALID_PLATFORM", message: "The platform is not windows, macos or linux.", issues: toIssues(platform.error) };
  }
  const extra = desktopRefusedSetExtensionSchema.safeParse(extension === undefined ? {} : extension);
  if (!extra.success) {
    const issues = toIssues(extra.error);
    return {
      ok: false,
      errorCode: "INVALID_EXTENSION",
      message: `The refused-set extension was refused whole: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      issues,
    };
  }
  const on = <T extends { readonly platform: DesktopPlatform }>(items: readonly T[]): readonly T[] => items.filter((item) => item.platform === platform.data);
  const refusedTargets = on([...BUILT_IN_DESKTOP_REFUSED_SET.refusedTargets, ...(extra.data.refusedTargets ?? [])]);
  const blockedChords = on([...BUILT_IN_DESKTOP_REFUSED_SET.blockedChords, ...(extra.data.blockedChords ?? [])]);
  const digest = sha384Digest(canonicalBytes({ platform: platform.data, refusedTargets, blockedChords }));
  return {
    ok: true,
    refusedSet: Object.freeze({ platform: platform.data, ...freezePolicy({ refusedTargets, blockedChords }), digest }),
  };
}

/** Checks the built-in data against its own schema; a test calls this so a bad edit fails CI, not a session. */
export const builtInDesktopRefusedSetIsValid = (): boolean => desktopRefusedSetExtensionSchema.safeParse(BUILT_IN_DESKTOP_REFUSED_SET).success;

// ---------------------------------------------------------------------------
// 4. Window matchers
// ---------------------------------------------------------------------------

export interface DesktopWindowOwner {
  /** The owning process's resolved image, read from the OS. */
  readonly image: Evidence<string>;
  readonly windowClass: Evidence<string>;
}

export interface DesktopWindowFacts extends DesktopWindowOwner {
  /** The owner chain, nearest first: the windows and processes that own or host this one. */
  readonly owners: Evidence<readonly DesktopWindowOwner[]>;
  /** Kept for the trace only. Never matched: a title can name any app. */
  readonly title?: string | undefined;
}

export type DesktopScreenState = "unlocked" | "locked" | "secure_desktop";

export type DesktopRefusalReason = "refused_target" | "screen_locked" | "shortcut_refused" | "evidence_unknown";

/** `unresolved` means the process, class or owner chain could not be read, so the window is refused without a look. */
export type DesktopTargetCategory = RefusedCategory | "unresolved";

export type DesktopTargetDecision =
  | { readonly outcome: "allow"; readonly reason: "allowed"; readonly ruleId: string; readonly app: string }
  | {
      readonly outcome: "refuse";
      readonly reason: DesktopRefusalReason;
      readonly ruleId: string;
      readonly category?: DesktopTargetCategory | undefined;
      readonly detail: string;
    };

type DesktopRefusal = Extract<DesktopTargetDecision, { outcome: "refuse" }>;

const refuse = (reason: DesktopRefusalReason, ruleId: string, detail: string, category?: DesktopTargetCategory): DesktopRefusal =>
  category === undefined ? { outcome: "refuse", reason, ruleId, detail } : { outcome: "refuse", reason, ruleId, category, detail };

/** The file name of a resolved image path, in lower case. */
export function desktopImageName(platform: DesktopPlatform, image: string): string {
  return (image.split(platform === "windows" ? /[\\/]/ : /\//).pop() ?? "").toLowerCase();
}

function refusedCategory(refusedSet: DesktopRefusedSet, image: string, windowClass: string | undefined): RefusedCategory | undefined {
  const name = desktopImageName(refusedSet.platform, image);
  const folded = windowClass?.toLowerCase();
  return refusedSet.refusedTargets.find((entry) =>
    (entry.image !== undefined && desktopImageName(refusedSet.platform, entry.image) === name)
    || (entry.windowClass !== undefined && folded !== undefined && entry.windowClass.toLowerCase() === folded))?.category;
}

/**
 * The check before every look or action in desktop mode, run again on every look: the lock state, then the window
 * and its owner chain against the refused set. On `allow`, `app` is the resolved image name to match against the
 * allowed list.
 */
export function checkDesktopTarget(
  refusedSet: DesktopRefusedSet,
  screen: Evidence<DesktopScreenState>,
  window: DesktopWindowFacts,
): DesktopTargetDecision {
  if (screen.state !== "known") return refuse("evidence_unknown", "desktop.screen_state_evidence", "Whether the screen is locked could not be read.");
  if (screen.value !== "unlocked") {
    return refuse("screen_locked", "desktop.screen_locked", screen.value === "locked" ? "The screen is locked." : "The secure desktop is showing.");
  }
  if (window.image.state !== "known") return refuse("refused_target", "desktop.unresolved", "The window's process could not be resolved.", "unresolved");
  if (window.windowClass.state === "unknown") return refuse("refused_target", "desktop.unresolved", "The window's class could not be read.", "unresolved");
  if (window.owners.state === "unknown") return refuse("refused_target", "desktop.unresolved", "The window's owners could not be read.", "unresolved");
  const chain: readonly DesktopWindowOwner[] = [window, ...(window.owners.state === "known" ? window.owners.value : [])];
  for (const [depth, link] of chain.entries()) {
    if (link.image.state !== "known") return refuse("refused_target", "desktop.unresolved", "A process in the window's owner chain could not be resolved.", "unresolved");
    if (link.windowClass.state === "unknown") return refuse("refused_target", "desktop.unresolved", "A window class in the owner chain could not be read.", "unresolved");
    const category = refusedCategory(refusedSet, link.image.value, link.windowClass.state === "known" ? link.windowClass.value : undefined);
    if (category) {
      return refuse("refused_target", `desktop.refused.${category}`, depth === 0 ? `The window is in the refused set (${category}).` : `The window is owned by a refused ${category}.`, category);
    }
  }
  return { outcome: "allow", reason: "allowed", ruleId: "desktop.refused_set_clear", app: desktopImageName(refusedSet.platform, window.image.value) };
}

export interface MarkedDesktopWindow {
  readonly window: DesktopWindowFacts;
  readonly decision: DesktopTargetDecision;
}

/** The root window list, each window marked, so the agent can see why it cannot act on a refused one. */
export function markRootWindows(
  refusedSet: DesktopRefusedSet,
  screen: Evidence<DesktopScreenState>,
  windows: readonly DesktopWindowFacts[],
): MarkedDesktopWindow[] {
  return windows.map((window) => ({ window, decision: checkDesktopTarget(refusedSet, screen, window) }));
}

export interface DesktopScreenPolicyInput {
  readonly refusedSet: DesktopRefusedSet;
  readonly manifest: PolicyManifest;
  readonly action: ScreenAction;
  readonly targetFacts: TargetFacts;
  readonly screen: Evidence<DesktopScreenState>;
  readonly window: DesktopWindowFacts;
  readonly nowMs: number;
}

/**
 * The refused set first, then main's `evaluateScreenPolicy` on the desktop surface with `targetFacts.app` replaced by
 * the resolved image name. The refused set therefore wins over the manifest's allowed list, and a caller-supplied app
 * name is never what the allowed list sees.
 */
export function evaluateDesktopScreenPolicy(input: DesktopScreenPolicyInput): PolicyDecision | DesktopRefusal {
  const target = checkDesktopTarget(input.refusedSet, input.screen, input.window);
  if (target.outcome === "refuse") return target;
  return evaluateScreenPolicy(
    input.manifest,
    { ...input.action, surface: "desktop" },
    { ...input.targetFacts, surface: "desktop", app: target.app },
    input.nowMs,
  );
}

/**
 * Trace options for a step the refused set decided. A refused step goes to the suppressed channel as
 * `private_window`, so nothing read from or about the window reaches disk; an allowed step needs no options.
 */
export function desktopRefusalTraceOptions(decision: DesktopTargetDecision): RedactTraceOptions | undefined {
  return decision.outcome === "refuse" && decision.reason !== "shortcut_refused" ? { suppressed: { reason: "private_window" } } : undefined;
}

// ---------------------------------------------------------------------------
// 5. Chord matcher
// ---------------------------------------------------------------------------

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", altgr: "alt", shift: "shift",
  meta: "meta", win: "meta", windows: "meta", super: "meta", cmd: "meta", command: "meta", os: "meta",
};
const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: "escape", del: "delete", return: "enter", " ": "space", spacebar: "space", arrowup: "up", arrowdown: "down",
};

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
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    if (key !== undefined) return undefined;
    key = KEY_ALIASES[lower] ?? lower;
  }
  return { modifiers, key };
}

/** True when `chord` holds every modifier of `blocked` and, if `blocked` names a key, the same key. */
const holds = (chord: Chord, blocked: Chord): boolean =>
  [...blocked.modifiers].every((m) => chord.modifiers.has(m)) && (blocked.key === undefined || blocked.key === chord.key);

export type DesktopChordDecision = { readonly outcome: "allow"; readonly reason: "allowed"; readonly ruleId: string } | DesktopRefusal;

/** Checks a key chord before anything is sent. There is no override. */
export function checkDesktopChord(refusedSet: DesktopRefusedSet, keys: unknown): DesktopChordDecision {
  const chord = parseChord(keys);
  if (!chord) return refuse("shortcut_refused", "desktop.chord_shape", "A chord is up to five names: modifiers and at most one key.");
  for (const never of NEVER_SENDABLE_CHORDS) {
    const blocked = parseChord(never);
    if (blocked && holds(chord, blocked)) return refuse("shortcut_refused", "desktop.chord_never_sendable", "This chord can never be sent.");
  }
  for (const entry of refusedSet.blockedChords) {
    const blocked = parseChord(entry.keys);
    // A malformed entry cannot pass the schema; if one ever did, refuse rather than skip it.
    if (!blocked) return refuse("shortcut_refused", "desktop.chord_entry_unreadable", "A blocked-chord entry could not be read.");
    if (holds(chord, blocked)) return refuse("shortcut_refused", "desktop.chord_blocked", `The chord holds the system chord ${entry.keys.join("+")}.`);
  }
  return { outcome: "allow", reason: "allowed", ruleId: "desktop.chord_clear" };
}

// ---------------------------------------------------------------------------
// 6. Close outcome (save prompts)
// ---------------------------------------------------------------------------

/** A process as the OS reports it: a process id alone can be reused, so its start time comes with it. */
export interface DesktopProcessIdentity {
  readonly pid: number;
  readonly startTimeMs: number;
}

export interface ClosedAppWindow {
  /** The window handle as the reader reports it, for example "0x1A2B". */
  readonly handle: string;
  readonly process: Evidence<DesktopProcessIdentity>;
  /** Owner window handles, nearest first. `absent` means an unowned top-level window. */
  readonly owners: Evidence<readonly string[]>;
  /** Whether the window is a modal dialog blocking its owner. */
  readonly modal: Evidence<boolean>;
  readonly role: Evidence<string>;
  readonly name: Evidence<string>;
}

/** What the reader saw after the close was sent: the app's process and the windows that may belong to it. */
export interface CloseSnapshot {
  readonly app: DesktopProcessIdentity;
  readonly windows: Evidence<readonly ClosedAppWindow[]>;
}

const processIdentitySchema: z.ZodType<DesktopProcessIdentity> = z.looseObject({
  pid: z.number().int().positive(),
  startTimeMs: z.number().int().nonnegative(),
});

const closedAppWindowSchema: z.ZodType<ClosedAppWindow> = z.looseObject({
  handle: z.string().trim().min(1).max(64),
  process: evidenceSchema(processIdentitySchema),
  owners: evidenceSchema(z.array(z.string().trim().min(1).max(64)).max(64)),
  modal: evidenceSchema(z.boolean()),
  role: evidenceSchema(z.string().max(256)),
  name: evidenceSchema(z.string().max(1024)),
});

export const closeSnapshotSchema: z.ZodType<CloseSnapshot> = z.looseObject({
  app: processIdentitySchema,
  windows: evidenceSchema(
    z
      .array(closedAppWindowSchema)
      .max(500)
      .refine((windows) => new Set(windows.map((w) => w.handle)).size === windows.length, "window handles must be unique"),
  ),
});

export interface PendingPrompt {
  readonly handle: string;
  /** `null` when the role or name could not be read; the prompt is still pending. */
  readonly role: string | null;
  readonly name: string | null;
}

export type CloseOutcome =
  | { readonly outcome: "closed"; readonly ruleId: "desktop.close.clean" }
  | {
      readonly outcome: "dialog_pending";
      readonly reason: "dialog_pending";
      readonly ruleId: "desktop.close.dialog_pending";
      readonly prompts: readonly PendingPrompt[];
      /** Always `"nothing"`: Save and Don't Save are the person's decision, never the driver's. */
      readonly pressed: "nothing";
      /** The run stops and reports the prompt. */
      readonly stopsRun: true;
      readonly detail: string;
    }
  | { readonly outcome: "still_open"; readonly ruleId: "desktop.close.still_open"; readonly handles: readonly string[]; readonly detail: string }
  | DesktopRefusal;

const sameProcess = (a: DesktopProcessIdentity, b: DesktopProcessIdentity): boolean => a.pid === b.pid && a.startTimeMs === b.startTimeMs;
const valueOrNull = (evidence: Evidence<string>): string | null => (evidence.state === "known" ? evidence.value : null);

/**
 * Judges a close from a snapshot of the closed app's windows. Pure: it reads no window and presses nothing.
 *
 * - The snapshot is outside data, so it is checked here; a snapshot that fails the schema is refused.
 * - A window belongs to the app when its process is the app's (id and start time), or when a window in its owner
 *   chain is one of the app's windows.
 * - A window whose process or owner chain cannot be read, or an app window whose modal state cannot be read, is
 *   refused (`evidence_unknown`): it could be a prompt, so it is never a clean close.
 * - A modal window of the app is `dialog_pending`, listed with its role and name. The result names no button.
 * - App windows that remain with no prompt are `still_open`. Only no app window at all is `closed`.
 */
export function checkCloseOutcome(snapshotInput: unknown): CloseOutcome {
  const parsed = closeSnapshotSchema.safeParse(snapshotInput);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join(".") || "$";
    return refuse("evidence_unknown", "desktop.close.snapshot_invalid", `The close snapshot could not be read (at ${where}).`, "unresolved");
  }
  const { app, windows } = parsed.data;
  if (windows.state === "unknown") return refuse("evidence_unknown", "desktop.close.windows_unreadable", "The app's windows could not be listed after the close.", "unresolved");
  const listed = windows.state === "known" ? windows.value : [];
  for (const window of listed) {
    if (window.process.state !== "known") {
      return refuse("evidence_unknown", "desktop.close.process_unreadable", `The process of window ${window.handle} could not be read.`, "unresolved");
    }
    if (window.owners.state === "unknown") {
      return refuse("evidence_unknown", "desktop.close.owners_unreadable", `The owner chain of window ${window.handle} could not be read.`, "unresolved");
    }
  }
  // A prompt may be hosted by another process via intermediate owner windows.
  // Missing or cyclic links cannot establish that the prompt is unrelated.
  const byHandle = new Map(listed.map((w) => [w.handle, w]));
  const membership = new Map<string, "app" | "other" | "unresolved">();
  function belongs(handle: string): "app" | "other" | "unresolved" {
    const known = membership.get(handle);
    if (known) return known;
    const window = byHandle.get(handle);
    if (!window) return "unresolved";
    membership.set(handle, "unresolved"); // A second visit before completion is a cycle.
    let state: "app" | "other" | "unresolved" = "other";
    if (window.process.state === "known" && sameProcess(window.process.value, app)) state = "app";
    else if (window.owners.state === "known") {
      for (const owner of window.owners.value) {
        const result = belongs(owner);
        if (result === "app") { state = "app"; break; }
        if (result === "unresolved") state = "unresolved";
      }
    }
    membership.set(handle, state);
    return state;
  }
  const appWindows = listed.filter((w) => belongs(w.handle) === "app");
  if (listed.some((w) => membership.get(w.handle) === "unresolved")) {
    return refuse("evidence_unknown", "desktop.close.owners_unreadable", "An owner chain could not be resolved to a window in the snapshot.", "unresolved");
  }
  const prompts: PendingPrompt[] = [];
  for (const window of appWindows) {
    if (window.modal.state !== "known") {
      return refuse("evidence_unknown", "desktop.close.modal_unreadable", `Whether window ${window.handle} is a modal dialog could not be read.`, "unresolved");
    }
    if (window.modal.value) prompts.push({ handle: window.handle, role: valueOrNull(window.role), name: valueOrNull(window.name) });
  }
  if (prompts.length > 0) {
    return {
      outcome: "dialog_pending",
      reason: "dialog_pending",
      ruleId: "desktop.close.dialog_pending",
      prompts,
      pressed: "nothing",
      stopsRun: true,
      detail: `The app shows ${prompts.length === 1 ? "a prompt" : `${prompts.length} prompts`} after the close; nothing was pressed and the run stops to report it.`,
    };
  }
  if (appWindows.length > 0) {
    return {
      outcome: "still_open",
      ruleId: "desktop.close.still_open",
      handles: appWindows.map((w) => w.handle),
      detail: "The app still has windows open after the close, with no prompt.",
    };
  }
  return { outcome: "closed", ruleId: "desktop.close.clean" };
}
