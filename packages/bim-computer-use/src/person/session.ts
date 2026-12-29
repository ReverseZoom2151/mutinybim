// SPDX-License-Identifier: Apache-2.0
//
// The person driver (#3530), slice 1. A person drives the screen loop through the same actions, policy and trace as
// an agent. They see what an agent would see: the view's one-use capture id, the screenshot and the numbered
// controls. They pick an action from the same list, and every pick goes through `checkAction` before anything
// happens. Every step, allowed or refused, goes into the normal trace, and the trace writer marks each line
// `actor: "person"`. The person gets no extra rights: this slice is read-only, so look and read are the only
// actions, and click, type and the rest are refused with the policy's own reason.

import path from "node:path";
import { createInterface } from "node:readline";
import { type Readable, type Writable } from "node:stream";
import { type CaptureId } from "../capture";
import { type AxTree, type Observation } from "../cdp/browser";
import { type Evidence } from "../evidence";
import { ACTIONS, checkAction, READ_ONLY_ACTIONS, type ActionName, type Policy } from "../policy";
import { INTERACTIVE_ROLES } from "../qc/checks";
import { redactUrl } from "../redact";
import { refuse, RefusedError, type Refusal } from "../refusal";
import { type TraceWriter } from "../trace";

/** What the person driver needs from a screen. The browser driver has both. */
export interface PersonScreen {
  /** The page's `host:port`, read where page script cannot fake it. Anything but `known` refuses. */
  pageHost(): Promise<Evidence<string>>;
  look(): Promise<Observation>;
}

/** One control the person can name by number. The name is page text: it is shown, never traced. */
export interface NumberedControl {
  readonly n: number;
  readonly role: string;
  /** `null` when the control has no accessible name or it could not be read. */
  readonly name: string | null;
}

export interface PersonView {
  readonly captureId: CaptureId;
  /** Scheme, host and path only. */
  readonly page: string;
  readonly navigations: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly screenshotSha384: string;
  /** Where the screenshot was kept, or `null` when the session keeps digests only. */
  readonly screenshotFile: string | null;
  readonly controls: readonly NumberedControl[];
  /** Why the list may be missing controls, when it may be. */
  readonly controlsCut: string | null;
}

export type PersonStep = { readonly ok: true; readonly action: "look" | "read"; readonly view: PersonView } | Refusal;

export const MAX_CONTROLS = 200;
const MAX_NAME = 80;

/** Page text is shown in a terminal: control characters (escape sequences among them) are dropped first. */
export function terminalSafe(text: string, max = MAX_NAME): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The interactive controls of a look, numbered from 1 in tree order. */
export function numberedControls(tree: AxTree): { controls: NumberedControl[]; cut: string | null } {
  const controls: NumberedControl[] = [];
  let more = false;
  for (const node of tree.nodes) {
    if (node.ignored === true) continue;
    const raw = node.role?.value;
    if (typeof raw !== "string" || !INTERACTIVE_ROLES.has(raw.toLowerCase())) continue;
    if (controls.length >= MAX_CONTROLS) {
      more = true;
      break;
    }
    const name = node.name?.value;
    const shown = typeof name === "string" ? terminalSafe(name) : "";
    controls.push({ n: controls.length + 1, role: raw.toLowerCase(), name: shown === "" ? null : shown });
  }
  const cut = more ? `only the first ${MAX_CONTROLS} controls are listed`
    : tree.complete ? null
    : `the accessibility tree was cut short (${tree.stopReason}); more controls may exist`;
  return { controls, cut };
}

const isAction = (value: unknown): value is ActionName => typeof value === "string" && (ACTIONS as readonly string[]).includes(value);

export class PersonSession {
  private steps = 0;
  private view: PersonView | null = null;
  private readonly startedAt: number;

  constructor(
    private readonly policy: Policy,
    private readonly trace: TraceWriter,
    private readonly screen: PersonScreen,
    private readonly now: () => number = Date.now,
  ) {
    // A person's steps go only into a person's trace, so the two kinds are never mixed in one file.
    if (!trace.marksPerson) throw new RefusedError(refuse("bad_policy", "the person driver writes only to a trace opened for a person"));
    this.startedAt = now();
  }

  /** The last view the person saw, if any. */
  get current(): PersonView | null {
    return this.view;
  }

  get traceStopped(): boolean {
    return this.trace.isStopped;
  }

  /** One step, chosen by the person. The policy decides, exactly as it would for an agent. */
  async step(action: unknown): Promise<PersonStep> {
    const pageHost = await this.screen.pageHost();
    const decision = checkAction(this.policy, { steps: this.steps, startedAt: this.startedAt, now: this.now() }, { action, pageHost });
    if (!decision.ok) return this.refused(action, decision);
    this.steps += 1;
    if (decision.action === "read") return this.read();
    return this.look();
  }

  private read(): PersonStep {
    const view = this.view;
    if (!view) return this.refused("read", refuse("evidence_unknown", "nothing has been seen yet; look first"));
    const stopped = this.trace.record({ kind: "read", action: "read", capture: view.captureId, controls: view.controls.length, controlsComplete: view.controlsCut === null });
    return stopped ?? { ok: true, action: "read", view };
  }

  private async look(): Promise<PersonStep> {
    let look: Observation;
    try {
      look = await this.screen.look();
    } catch (error) {
      return this.refused("look", error instanceof RefusedError ? error.refusal : refuse("evidence_unknown", "the look could not be taken"));
    }
    const stored = this.trace.putBlob(look.screenshot, "png");
    if ("ok" in stored) return this.refused("look", stored);
    const { controls, cut } = numberedControls(look.tree);
    const view: PersonView = {
      captureId: look.captureId,
      page: redactUrl(look.frame.url),
      navigations: look.frame.navigations,
      viewport: { width: look.frame.viewport.width, height: look.frame.viewport.height },
      screenshotSha384: stored.sha384,
      screenshotFile: stored.file ? path.join(this.trace.dir, stored.file) : null,
      controls,
      controlsCut: cut,
    };
    const stopped = this.trace.record({
      kind: "look", action: "look", capture: look.captureId, screenshotSha384: stored.sha384, navigations: look.frame.navigations,
      width: view.viewport.width, height: view.viewport.height, treeNodes: look.tree.nodes.length, complete: look.tree.complete,
      stopReason: look.tree.stopReason, controls: controls.length,
    });
    if (stopped) return stopped;
    this.view = view;
    return { ok: true, action: "look", view };
  }

  private refused(action: unknown, refusal: Refusal): Refusal {
    // Only a name on the list is written; anything else the person typed stays out of the trace.
    this.trace.record({ kind: "refusal", action: isAction(action) ? action : "unrecognised", code: refusal.code, effect: refusal.effect, detail: refusal.detail });
    return refusal;
  }
}

export type PersonCommand =
  | { readonly kind: "action"; readonly action: string; readonly extra: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "quit" }
  | { readonly kind: "empty" };

/**
 * One line from the person. The first word is the action, passed to the policy exactly as typed, so a person hears
 * the same refusal an agent would. Slice 1 actions take no arguments.
 */
export function parsePersonLine(line: string): PersonCommand {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first === undefined) return { kind: "empty" };
  if (first === "help" || first === "?") return { kind: "help" };
  if (first === "quit" || first === "exit") return { kind: "quit" };
  return { kind: "action", action: first, extra: words.length > 1 };
}

export function helpText(): string {
  const lines = ACTIONS.map((name) => `  ${name.padEnd(7)}${READ_ONLY_ACTIONS.includes(name) ? "allowed" : "refused in read-only mode"}`);
  return [
    "Pick an action from the same list an agent gets. The policy checks every one.",
    ...lines,
    "  look   takes a screenshot and lists the view's controls; read lists the controls of the last look.",
    "  help   shows this; quit ends the session.",
  ].join("\n");
}

export function viewText(step: Exclude<PersonStep, Refusal>): string {
  const { view } = step;
  if (step.action === "look") {
    return [
      `look: ${view.captureId}`,
      `  page ${view.page}, navigation ${view.navigations}, ${view.viewport.width}x${view.viewport.height}`,
      `  screenshot sha384 ${view.screenshotSha384.slice(0, 16)}…, ${view.screenshotFile ? `saved at ${view.screenshotFile}` : "not kept (start with --keep-captures to keep it)"}`,
      `  ${view.controls.length} control(s); type "read" to list them${view.controlsCut ? ` (${view.controlsCut})` : ""}`,
    ].join("\n");
  }
  const rows = view.controls.map((control) => `  ${String(control.n).padStart(3)} ${control.role.padEnd(12)} ${control.name ?? "(no name)"}`);
  return [`controls in ${view.captureId}:`, ...(rows.length ? rows : ["  none"]), ...(view.controlsCut ? [`  ${view.controlsCut}`] : [])].join("\n");
}

export const refusalText = (refusal: Refusal): string => `refused: ${refusal.code}: ${refusal.detail}`;

/**
 * The terminal prompt. Reads one action per line until quit, the end of input, an abort or a stopped trace.
 * It reads only the streams it is given and opens no listener.
 */
export async function runPersonPrompt(session: PersonSession, io: { input: Readable; output: Writable; signal?: AbortSignal }): Promise<"quit" | "ended" | "trace_stopped"> {
  const write = (text: string) => io.output.write(`${text}\n`);
  const lines = createInterface({ input: io.input, terminal: false, ...(io.signal ? { signal: io.signal } : {}) });
  write(helpText());
  io.output.write("person> ");
  try {
    for await (const line of lines) {
      const command = parsePersonLine(line);
      if (command.kind === "quit") return "quit";
      if (command.kind === "help") write(helpText());
      if (command.kind === "action") {
        if (command.extra) write("note: actions take no arguments in read-only mode; the rest of the line is ignored");
        const step = await session.step(command.action);
        write(step.ok ? viewText(step) : refusalText(step));
        if (session.traceStopped) {
          write("the trace stopped recording, so the session ends");
          return "trace_stopped";
        }
      }
      io.output.write("person> ");
    }
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) throw error;
  } finally {
    lines.close();
  }
  return "ended";
}
