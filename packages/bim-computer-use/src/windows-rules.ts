// SPDX-License-Identifier: Apache-2.0
//
// Rules the Windows desktop driver (slice 6 of #3449) must follow from its first read-only spike (#3525). Pure: no
// native code, no windows, no processes. The helper that reads UI Automation hands its raw reads in as Evidence and
// these functions decide. Each one turns a silent wrong answer that a published Windows bridge has shipped (a click on
// the wrong control, a picture of the wrong window) into a named refusal. A state that could not be read always
// counts as the unsafe one. The helper process rules (one operation per process, no console, UTF-8 JSON lines) belong
// to the helper wrapper, not here.

import { type Evidence } from "./evidence";
import { refuse, type Refusal } from "./refusal";

/** Positive evidence of "no". Not the same as `!saidYes`, which also covers absent and unknown. */
const provenFalse = (evidence: Evidence<boolean>): boolean => evidence.state === "known" && evidence.value === false;
const provenTrue = (evidence: Evidence<boolean>): boolean => evidence.state === "known" && evidence.value === true;

/** A rectangle in physical virtual-screen pixels. x and y can be negative: a monitor left of or above the primary. */
export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const finiteRect = (r: ScreenRect) => [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width >= 0 && r.height >= 0;

/** Area two rectangles share, 0 when they do not overlap or either is malformed. */
export function overlapArea(a: ScreenRect, b: ScreenRect): number {
  if (!finiteRect(a) || !finiteRect(b)) return 0;
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** On screen means it shares some area with a monitor. Negative coordinates are a monitor, not "off screen". */
export const onScreen = (bounds: ScreenRect, monitors: readonly ScreenRect[]): boolean => monitors.some((m) => overlapArea(bounds, m) > 0);

/** Wholly on screen: every pixel is on some monitor. Monitors never overlap in the virtual screen. */
const whollyOnScreen = (bounds: ScreenRect, monitors: readonly ScreenRect[]): boolean =>
  bounds.width * bounds.height > 0 && monitors.reduce((sum, m) => sum + overlapArea(bounds, m), 0) === bounds.width * bounds.height;

// ---- Rule 4: a window that does not answer is not walked -------------------------------------------------------

/** How long a window may take to answer a no-op message sent with a timeout before its tree is walked. */
export const RESPONSIVE_TIMEOUT_MS = 500;

/** `replyMillis` is how long the window took to answer, or unknown when the message timed out or failed. */
export function checkResponsive(replyMillis: Evidence<number>, timeoutMs: number = RESPONSIVE_TIMEOUT_MS): { readonly ok: true } | Refusal {
  if (replyMillis.state !== "known") return refuse("app_unresponsive", "the window did not answer, so its tree is not read");
  const ms = replyMillis.value;
  if (!Number.isFinite(ms) || ms < 0 || ms > timeoutMs) return refuse("app_unresponsive", `the window took longer than ${timeoutMs} ms to answer`);
  return { ok: true };
}

// ---- Rule 5: identity is proven or refused -------------------------------------------------------------------

export interface ElementIdentity {
  /** UI Automation RuntimeId. Some apps return an empty one, which proves nothing. */
  readonly runtimeId: Evidence<readonly number[]>;
  /** AutomationId, kept for the trace. Never proof on its own: two controls can share one. */
  readonly automationId: Evidence<string>;
}

export type SameElement = { readonly ok: true; readonly same: boolean } | Refusal;

const usableRuntimeId = (id: Evidence<readonly number[]>): readonly number[] | null =>
  id.state === "known" && id.value.length > 0 && id.value.every(Number.isInteger) ? id.value : null;

/**
 * Whether two reads are the same control. `compared` is the answer of UI Automation's CompareElements on the two live
 * elements, when the driver still holds both; it wins. Otherwise two non-empty RuntimeIds decide. Empty or unread
 * RuntimeIds, and AutomationIds of any kind, prove nothing: the answer is `identity_unproven`.
 */
export function sameElement(a: ElementIdentity, b: ElementIdentity, compared?: Evidence<boolean>): SameElement {
  if (compared?.state === "known") return { ok: true, same: compared.value };
  const left = usableRuntimeId(a.runtimeId);
  const right = usableRuntimeId(b.runtimeId);
  if (!left || !right) return refuse("identity_unproven", "a control has no usable RuntimeId, and an AutomationId alone is not proof");
  return { ok: true, same: left.length === right.length && left.every((part, i) => part === right[i]) };
}

/** Finds the control from an earlier look in a fresh read. Exactly one proven match, or a refusal; never a substitute. */
export function refind(target: ElementIdentity, candidates: readonly ElementIdentity[]): { readonly ok: true; readonly index: number } | Refusal {
  const matches: number[] = [];
  candidates.forEach((candidate, index) => {
    const result = sameElement(target, candidate);
    if (result.ok && result.same) matches.push(index);
  });
  const [only] = matches;
  if (matches.length === 1 && only !== undefined) return { ok: true, index: only };
  return refuse("identity_unproven", matches.length === 0 ? "no control in the new read is proven to be the one from the look" : "more than one control matches the one from the look");
}

// ---- Rule 6: which window is the app's -------------------------------------------------------------------------

export interface WindowRead {
  /** The window handle as the helper reports it, for example "0x1A2B". */
  readonly handle: string;
  /** The owner window's handle, or null for an unowned top-level window. A modal dialog is owned by the window it blocks. */
  readonly ownerHandle: string | null;
  readonly bounds: ScreenRect;
  readonly visible: Evidence<boolean>;
  readonly minimized: Evidence<boolean>;
  /** DWM cloaking: on another virtual desktop, or hidden by the shell while still "visible". */
  readonly cloaked: Evidence<boolean>;
  readonly enabled: Evidence<boolean>;
  /** WS_EX_TOOLWINDOW: tooltips, floating palettes and other helper windows. */
  readonly toolWindow: Evidence<boolean>;
  /** The window's own DPI (per-monitor awareness); 96 is 100%. */
  readonly dpi: Evidence<number>;
}

/** Narrower or shorter than this, a window is a helper (or nothing a person can see) and gets no picture. */
export const MIN_WINDOW_SIDE = 32;
const tiny = (r: ScreenRect) => !finiteRect(r) || r.width < MIN_WINDOW_SIDE || r.height < MIN_WINDOW_SIDE;

const isNormal = (w: WindowRead) =>
  w.ownerHandle === null && provenTrue(w.visible) && provenFalse(w.cloaked) && provenFalse(w.toolWindow) && !tiny(w.bounds);

/**
 * The window that stands for an app, from all of one process's top-level windows in z-order, top first. A normal
 * window beats the tiny helper windows the same process owns. A disabled window hands over to the open dialog it owns.
 */
export function pickAppWindow(windows: readonly WindowRead[]): { readonly ok: true; readonly window: WindowRead } | Refusal {
  let chosen = windows.find(isNormal);
  if (!chosen) return refuse("identity_unproven", "the app has no visible normal window");
  for (let hops = 0; hops <= windows.length; hops += 1) {
    if (provenTrue(chosen.enabled)) return { ok: true, window: chosen };
    if (!provenFalse(chosen.enabled)) return refuse("identity_unproven", "whether the app's window takes input could not be read");
    const owner: WindowRead = chosen;
    const dialog = windows.find((w) => w.ownerHandle === owner.handle && provenTrue(w.visible) && provenFalse(w.cloaked) && !tiny(w.bounds));
    if (!dialog) return refuse("identity_unproven", "the app's window is disabled and no open dialog of its own was found");
    chosen = dialog;
  }
  return refuse("identity_unproven", "the app's windows own each other in a loop");
}

// ---- Rule 7: what is never read --------------------------------------------------------------------------------

/** A control's value is read only when it is proven not to be a password field. Unknown counts as a password. */
export const mayReadValue = (isPassword: Evidence<boolean>): boolean => provenFalse(isPassword);

/** Window classes where reading the selected text can crash the helper in a way `try/catch` cannot contain. */
export const SELECTED_TEXT_CRASH_CLASSES: readonly string[] = Object.freeze(["Chrome_WidgetWin_1", "Chrome_RenderWidgetHostHWND"]);

export const mayReadSelectedText = (windowClassName: string): boolean => !SELECTED_TEXT_CRASH_CLASSES.includes(windowClassName);

// ---- Rules 9 and 10: when a look gets a picture -----------------------------------------------------------------

export type NoPictureReason = "not_visible" | "minimized" | "cloaked" | "tiny" | "offscreen" | "scale_unknown";

export type LookPlan =
  | { readonly picture: true; readonly scale: number }
  /** The tree is still returned. No picture, and every pixel action is refused for this look. */
  | { readonly picture: false; readonly reason: NoPictureReason; readonly pixelActions: false };

/**
 * Whether a look at this window may take a picture. A hidden, minimized, cloaked, tiny or offscreen window, or one
 * whose scale could not be read, gets none: no image is better than a wrong one. The scale is read per window.
 */
export function planLook(window: WindowRead, monitors: readonly ScreenRect[]): LookPlan {
  const none = (reason: NoPictureReason): LookPlan => ({ picture: false, reason, pixelActions: false });
  if (!provenTrue(window.visible)) return none("not_visible");
  if (!provenFalse(window.minimized)) return none("minimized");
  if (!provenFalse(window.cloaked)) return none("cloaked");
  if (tiny(window.bounds)) return none("tiny");
  if (!onScreen(window.bounds, monitors)) return none("offscreen");
  const dpi = window.dpi;
  if (dpi.state !== "known" || !Number.isFinite(dpi.value) || dpi.value <= 0) return none("scale_unknown");
  return { picture: true, scale: dpi.value / 96 };
}

// ---- Rule 8: where the picture comes from ----------------------------------------------------------------------

export interface PrintWindowRead {
  /** The handle PrintWindow was called on. */
  readonly handle: string;
  /** PW_RENDERFULLCONTENT was passed. Without it a GPU-drawn window comes back as its background only. */
  readonly fullContent: boolean;
  /** The picture is one flat colour: the window drew nothing into it. */
  readonly blank: Evidence<boolean>;
}

export interface CaptureInput {
  /** The window the tree came from. The picture must be of this same handle. */
  readonly window: WindowRead;
  readonly printWindow: Evidence<PrintWindowRead>;
  /** Every window above the target in z-order, any process, top first; unknown when the order could not be read. */
  readonly windowsAbove: Evidence<readonly WindowRead[]>;
  readonly monitors: readonly ScreenRect[];
}

export type CaptureSource = { readonly ok: true; readonly source: "print_window" | "screen_copy" } | Refusal;

/**
 * PrintWindow with full content on the tree's own handle comes first. Copying screen pixels is allowed only when the
 * target is wholly on screen and no window above it may cover any of it; otherwise the copy could show another app
 * as if it were the target, so the answer is `capture_unavailable`.
 */
export function chooseCapture(input: CaptureInput): CaptureSource {
  const pw = input.printWindow;
  if (pw.state === "known" && pw.value.handle === input.window.handle && pw.value.fullContent && provenFalse(pw.value.blank)) {
    return { ok: true, source: "print_window" };
  }
  const bounds = input.window.bounds;
  if (!whollyOnScreen(bounds, input.monitors)) return refuse("capture_unavailable", "the window is not wholly on screen, so screen pixels would not be all of it");
  const above = input.windowsAbove;
  if (above.state !== "known") return refuse("capture_unavailable", "the windows above the target could not be read, so screen pixels may show another app");
  const mayCover = (w: WindowRead) => !provenFalse(w.visible) && !provenTrue(w.cloaked) && overlapArea(w.bounds, bounds) > 0;
  if (above.value.some(mayCover)) return refuse("capture_unavailable", "another window covers part of the target, so screen pixels would show it");
  return { ok: true, source: "screen_copy" };
}

// ---- Rule 11 (acting slices): a hit test fails closed ----------------------------------------------------------

export interface HitTestRead {
  /** The control at the point. */
  readonly hit: ElementIdentity;
  /** Its ancestors, nearest first, up to the window. */
  readonly ancestors: readonly ElementIdentity[];
}

/** A pixel action may go ahead only when the point is proven to land on the target or one of its children. */
export function checkHitTest(target: ElementIdentity, hitTest: Evidence<HitTestRead>): { readonly ok: true } | Refusal {
  if (hitTest.state !== "known") return refuse("target_occluded", "the hit test did not answer, so the point is not proven to land on the target");
  // A child with no usable id (a button's text, say) is fine when a proven ancestor is the target.
  let unproven = false;
  for (const element of [hitTest.value.hit, ...hitTest.value.ancestors]) {
    const result = sameElement(target, element);
    if (!result.ok) unproven = true;
    else if (result.same) return { ok: true };
  }
  return refuse("target_occluded", unproven ? "the point is not proven to land on the target" : "the point lands on another control");
}
