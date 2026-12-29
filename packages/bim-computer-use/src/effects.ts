// SPDX-License-Identifier: Apache-2.0
//
// Desktop side effects (#3511). The mode (#3449) says which pages and apps may be touched. This says what an action
// may do to the person's own desktop while they keep working: bring a window to the front, move the real pointer or
// overwrite the clipboard. Each way of carrying out an action declares its effects from a fixed list, and the session
// setting is checked before dispatch, separately from the mode.
//
// Background is the default and allows none of the three. Foreground is chosen once, when the session starts, and is
// frozen from then on; nothing here changes it. One method is chosen per action and sent once: a failed background
// method is never retried another way, and the failure goes back to the person.

import { z } from "zod";
import { ACTIONS, type ActionName } from "./policy";
import { refuse, type Refusal } from "./refusal";

/** The fixed effect list. An action's method may declare any of these; anything else is not an effect. */
export const ACTION_EFFECTS = ["takes_focus", "moves_pointer", "writes_clipboard"] as const;
export type ActionEffect = (typeof ACTION_EFFECTS)[number];

/** How an action reaches the target. The first three never touch the person's focus, pointer or clipboard. */
export const INPUT_METHODS = ["observe", "accessibility_action", "set_value", "pointer", "keyboard", "clipboard"] as const;
export type InputMethod = (typeof INPUT_METHODS)[number];

/**
 * The verbs whose effects are declared: the #3449 action set plus hover and drag, which only a real pointer can do.
 * Declaring an effect does not make a verb allowed: `checkAction` in the policy still decides that by mode, and it
 * does not know hover or drag yet.
 */
export const EFFECT_VERBS = [...ACTIONS, "hover", "drag"] as const;
export type EffectVerb = ActionName | "hover" | "drag";

type Declarations = Readonly<Record<EffectVerb, Readonly<Partial<Record<InputMethod, readonly ActionEffect[]>>>>>;

/**
 * Each verb's methods, in order of preference, with the effects each one has. Effect-free methods come first, so a
 * method with effects is only chosen when no effect-free one is offered.
 */
export const EFFECT_DECLARATIONS: Declarations = deepFreeze({
  look: { observe: [] },
  read: { observe: [] },
  wait: { observe: [] },
  click: { accessibility_action: [], pointer: ["takes_focus", "moves_pointer"] },
  type: { set_value: [], keyboard: ["takes_focus"], clipboard: ["takes_focus", "writes_clipboard"] },
  key: { keyboard: ["takes_focus"] },
  scroll: { accessibility_action: [], pointer: ["moves_pointer"] },
  hover: { pointer: ["moves_pointer"] },
  drag: { pointer: ["takes_focus", "moves_pointer"] },
});

export type InputSetting = "background" | "foreground";

export interface EffectSetting {
  readonly input: InputSetting;
  /** The effects this session allows. Empty in background. */
  readonly allowed: readonly ActionEffect[];
}

const settingInput = z.strictObject({ input: z.enum(["background", "foreground"]).optional() });

/**
 * Builds the session's frozen setting. Nothing given means background. Foreground must be asked for by name; unknown
 * keys or values are refused rather than read as either setting.
 */
export function createEffectSetting(input: unknown = {}): { ok: true; setting: EffectSetting } | Refusal {
  const parsed = settingInput.safeParse(input);
  if (!parsed.success) return refuse("bad_policy", "the input setting must be background or foreground and nothing else");
  const chosen: InputSetting = parsed.data.input ?? "background";
  const allowed: readonly ActionEffect[] = Object.freeze(chosen === "foreground" ? [...ACTION_EFFECTS] : []);
  return { ok: true, setting: Object.freeze({ input: chosen, allowed }) };
}

/** A refusal for effects the setting does not allow. It always names every effect that was refused. */
export interface EffectRefusal extends Refusal {
  readonly code: "effect_not_allowed";
  readonly refusedEffects: readonly ActionEffect[];
}

export type EffectDecision =
  | { readonly ok: true; readonly verb: EffectVerb; readonly method: InputMethod; readonly effects: readonly ActionEffect[] }
  | EffectRefusal
  | Refusal;

const isVerb = (value: unknown): value is EffectVerb => typeof value === "string" && (EFFECT_VERBS as readonly string[]).includes(value);
const isMethod = (value: unknown): value is InputMethod => typeof value === "string" && (INPUT_METHODS as readonly string[]).includes(value);

const EFFECT_WORDS: Readonly<Record<ActionEffect, string>> = {
  takes_focus: "take focus",
  moves_pointer: "move the pointer",
  writes_clipboard: "write the clipboard",
};

const refuseEffects = (verb: EffectVerb, method: InputMethod, effects: readonly ActionEffect[], setting: EffectSetting): EffectRefusal => {
  const words = effects.map((effect) => `${EFFECT_WORDS[effect]} (${effect})`).join(" and ");
  return {
    ...refuse("effect_not_allowed", `${verb} by ${method} would ${words}, which the ${setting.input} setting does not allow`),
    code: "effect_not_allowed",
    refusedEffects: Object.freeze([...effects]),
  };
};

/** Checks one named method for a verb against the setting. The verb and method come from the caller, so both are checked. */
export function checkEffects(setting: EffectSetting, verb: unknown, method: unknown): EffectDecision {
  if (!isVerb(verb)) return refuse("unknown_action", "the action is not one with declared effects");
  if (!isMethod(method)) return refuse("method_not_allowed", "the input method is not one with declared effects");
  const effects = EFFECT_DECLARATIONS[verb][method];
  if (!effects) return refuse("method_not_allowed", `${verb} has no declared ${method} method`);
  const refused = effects.filter((effect) => !setting.allowed.includes(effect));
  if (refused.length > 0) return refuseEffects(verb, method, refused, setting);
  return { ok: true, verb, method, effects };
}

/**
 * Chooses the one method to use, from those the driver offers, in declaration order. A method with effects is chosen
 * only when the setting allows all of them and no effect-free method is offered. When nothing fits, the refusal names
 * the effects of the first offered method that stood in the way.
 */
export function chooseMethod(setting: EffectSetting, verb: unknown, offered: readonly InputMethod[]): EffectDecision {
  if (!isVerb(verb)) return refuse("unknown_action", "the action is not one with declared effects");
  let firstRefusal: EffectRefusal | undefined;
  for (const method of Object.keys(EFFECT_DECLARATIONS[verb]) as InputMethod[]) {
    if (!offered.includes(method)) continue;
    const decision = checkEffects(setting, verb, method);
    if (decision.ok) return decision;
    if (decision.code === "effect_not_allowed") firstRefusal ??= decision as EffectRefusal;
  }
  return firstRefusal ?? refuse("method_not_allowed", `the driver offers no declared way to ${verb}`);
}

export type DispatchOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly anythingSent: boolean };

/**
 * Sends an allowed decision once. A failure comes back as a refusal for the person; it never tries another method,
 * so a failed accessibility click is not turned into a pointer click. `reason` is our own words from the driver.
 */
export async function dispatchOnce(
  decision: EffectDecision,
  send: (method: InputMethod) => Promise<DispatchOutcome>,
): Promise<{ readonly ok: true; readonly method: InputMethod } | Refusal> {
  if (!decision.ok) return decision;
  const outcome = await send(decision.method);
  if (outcome.ok) return { ok: true, method: decision.method };
  return refuse("dispatch_failed", `${decision.verb} by ${decision.method} failed (${outcome.reason}); it was not tried another way`, outcome.anythingSent ? "sent_and_failed" : "nothing_sent");
}

function deepFreeze<T extends object>(value: T): T {
  for (const inner of Object.values(value)) if (inner && typeof inner === "object" && !Object.isFrozen(inner)) deepFreeze(inner as object);
  return Object.freeze(value);
}
