/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import {
  ACTION_EFFECTS, checkEffects, chooseMethod, createEffectSetting, dispatchOnce, EFFECT_DECLARATIONS, EFFECT_VERBS, INPUT_METHODS,
  type DispatchOutcome, type EffectSetting, type InputMethod,
} from "../src/effects";
import { ACTIONS } from "../src/policy";
import { REFUSAL_CODES } from "../src/refusal";

function setting(input?: unknown): EffectSetting {
  const made = createEffectSetting(input);
  if (!made.ok) throw new Error(made.code);
  return made.setting;
}
const background = setting();
const foreground = setting({ input: "foreground" });
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);
const refusedEffects = (result: object) => (result as { refusedEffects?: readonly string[] }).refusedEffects;

describe("effect declarations", () => {
  it("declares every #3449 action, plus hover and drag", () => {
    for (const action of ACTIONS) expect(Object.keys(EFFECT_DECLARATIONS)).toContain(action);
    expect(Object.keys(EFFECT_DECLARATIONS).sort()).toEqual([...EFFECT_VERBS].sort());
  });

  it("uses only the fixed effect list and the known methods", () => {
    for (const methods of Object.values(EFFECT_DECLARATIONS)) {
      for (const [method, effects] of Object.entries(methods)) {
        expect(INPUT_METHODS).toContain(method);
        for (const effect of effects ?? []) expect(ACTION_EFFECTS).toContain(effect);
      }
    }
  });

  it("keeps observing, accessibility actions and set value free of effects", () => {
    for (const methods of Object.values(EFFECT_DECLARATIONS)) {
      for (const method of ["observe", "accessibility_action", "set_value"] as const) {
        if (methods[method]) expect(methods[method]).toEqual([]);
      }
    }
  });

  it("is frozen, so no caller can relax a declaration", () => {
    expect(Object.isFrozen(EFFECT_DECLARATIONS) && Object.isFrozen(EFFECT_DECLARATIONS.hover) && Object.isFrozen(EFFECT_DECLARATIONS.hover.pointer)).toBe(true);
  });

  it("adds both new refusal codes to the shared list", () => {
    expect(REFUSAL_CODES).toEqual(expect.arrayContaining(["effect_not_allowed", "dispatch_failed"]));
  });
});

describe("the session setting", () => {
  it("is background by default and allows no effect", () => {
    expect(background).toEqual({ input: "background", allowed: [] });
    expect(setting({ input: "background" })).toEqual(background);
  });

  it("allows the declared effects only when foreground is asked for by name", () => {
    expect(foreground.input).toBe("foreground");
    expect([...foreground.allowed].sort()).toEqual([...ACTION_EFFECTS].sort());
  });

  it("refuses anything else rather than guessing a setting", () => {
    for (const input of [{ input: "Foreground" }, { input: true }, { input: "foreground", allowed: ["moves_pointer"] }, { foreground: true }, "foreground", null]) {
      expect(code(createEffectSetting(input))).toBe("bad_policy");
    }
  });

  it("is frozen from the start, so the model cannot turn foreground on", () => {
    expect(Object.isFrozen(background) && Object.isFrozen(background.allowed)).toBe(true);
    expect(() => (background.allowed as string[]).push("moves_pointer")).toThrow();
    expect(code(checkEffects(background, "hover", "pointer"))).toBe("effect_not_allowed");
  });
});

describe("checking effects before dispatch", () => {
  it("passes a click through an accessibility action in background", () => {
    expect(checkEffects(background, "click", "accessibility_action")).toEqual({ ok: true, verb: "click", method: "accessibility_action", effects: [] });
  });

  it("refuses a hover in background and passes it in foreground", () => {
    const refused = checkEffects(background, "hover", "pointer");
    expect(code(refused)).toBe("effect_not_allowed");
    expect(refusedEffects(refused)).toEqual(["moves_pointer"]);
    expect(refused.ok ? "" : refused.effect).toBe("nothing_sent");
    expect(checkEffects(foreground, "hover", "pointer")).toEqual({ ok: true, verb: "hover", method: "pointer", effects: ["moves_pointer"] });
  });

  it("refuses a clipboard write unless foreground", () => {
    const refused = checkEffects(background, "type", "clipboard");
    expect(code(refused)).toBe("effect_not_allowed");
    expect(refusedEffects(refused)).toEqual(["takes_focus", "writes_clipboard"]);
    expect(refused.ok ? "" : refused.detail).toContain("writes_clipboard");
    expect(checkEffects(foreground, "type", "clipboard").ok).toBe(true);
    expect(checkEffects(background, "type", "set_value").ok).toBe(true);
  });

  it("names the refused effect in every refusal", () => {
    for (const verb of EFFECT_VERBS) {
      for (const [method, effects] of Object.entries(EFFECT_DECLARATIONS[verb])) {
        const decision = checkEffects(background, verb, method);
        if (effects && effects.length > 0) {
          expect(code(decision)).toBe("effect_not_allowed");
          expect(refusedEffects(decision)).toEqual(effects);
          for (const effect of effects) expect(decision.ok ? "" : decision.detail).toContain(effect);
        } else {
          expect(decision.ok).toBe(true);
        }
      }
    }
  });

  it("refuses a verb or method it does not know, and a method a verb does not have", () => {
    for (const verb of ["Hover", "shell", "", null, 3, undefined]) expect(code(checkEffects(foreground, verb, "pointer"))).toBe("unknown_action");
    for (const method of ["Pointer", "physical", "", null]) expect(code(checkEffects(foreground, "click", method))).toBe("method_not_allowed");
    expect(code(checkEffects(foreground, "hover", "accessibility_action"))).toBe("method_not_allowed");
    expect(code(checkEffects(foreground, "look", "pointer"))).toBe("method_not_allowed");
  });
});

describe("choosing one method", () => {
  it("prefers the effect-free method even in foreground", () => {
    const chosen = chooseMethod(foreground, "click", ["pointer", "accessibility_action"]);
    expect(chosen.ok && chosen.method).toBe("accessibility_action");
  });

  it("does not fall back to the pointer in background when the accessibility path is missing", () => {
    const refused = chooseMethod(background, "click", ["pointer"]);
    expect(code(refused)).toBe("effect_not_allowed");
    expect(refusedEffects(refused)).toEqual(["takes_focus", "moves_pointer"]);
    const chosen = chooseMethod(foreground, "click", ["pointer"]);
    expect(chosen.ok && chosen.method).toBe("pointer");
  });

  it("refuses when the driver offers no declared method", () => {
    expect(code(chooseMethod(foreground, "hover", ["accessibility_action"]))).toBe("method_not_allowed");
    expect(code(chooseMethod(foreground, "click", []))).toBe("method_not_allowed");
    expect(code(chooseMethod(foreground, "eval", ["observe"]))).toBe("unknown_action");
  });
});

describe("dispatching once", () => {
  function driver(outcomes: Partial<Record<InputMethod, DispatchOutcome>>) {
    const sent: InputMethod[] = [];
    const send = async (method: InputMethod): Promise<DispatchOutcome> => {
      sent.push(method);
      return outcomes[method] ?? { ok: true };
    };
    return { sent, send };
  }

  it("never retries a failed background click as a pointer click", async () => {
    const fake = driver({ accessibility_action: { ok: false, reason: "the control has no invoke action", anythingSent: false } });
    const decision = chooseMethod(background, "click", ["accessibility_action", "pointer"]);
    const result = await dispatchOnce(decision, fake.send);
    expect(fake.sent).toEqual(["accessibility_action"]);
    expect(code(result)).toBe("dispatch_failed");
    expect(result.ok ? "" : result.effect).toBe("nothing_sent");
    expect(code(checkEffects(background, "click", "pointer"))).toBe("effect_not_allowed");
  });

  it("does not retry in foreground either, and says when something was sent", async () => {
    const fake = driver({ accessibility_action: { ok: false, reason: "no response", anythingSent: true } });
    const result = await dispatchOnce(chooseMethod(foreground, "click", ["accessibility_action", "pointer"]), fake.send);
    expect(fake.sent).toEqual(["accessibility_action"]);
    expect(result.ok ? "" : result.effect).toBe("sent_and_failed");
  });

  it("sends nothing for a refused decision", async () => {
    const fake = driver({});
    const result = await dispatchOnce(checkEffects(background, "hover", "pointer"), fake.send);
    expect(fake.sent).toEqual([]);
    expect(code(result)).toBe("effect_not_allowed");
  });

  it("sends an allowed decision once and reports its method", async () => {
    const fake = driver({});
    expect(await dispatchOnce(checkEffects(background, "type", "set_value"), fake.send)).toEqual({ ok: true, method: "set_value" });
    expect(fake.sent).toEqual(["set_value"]);
  });
});
