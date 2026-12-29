/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import {
  DEFAULT_SCREEN_IMAGES, MAX_SCREEN_IMAGES, placeholderText, shouldSendImage, trimScreens, unchangedNote,
  type ScreenStep, type SentImage,
} from "../src/screen-history";
import { sha384 } from "../src/trace";

const pngLike = (seed: number) => {
  const bytes = Buffer.alloc(4096);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31 + seed) & 0xff;
  return bytes;
};

function steps(count: number): ScreenStep[] {
  return Array.from({ length: count }, (_, i) => {
    const bytes = pngLike(i);
    return {
      step: i + 1,
      text: `look ${i + 1}`,
      screen: { kind: "image", viewId: `cap_0011223344556677_${(i + 1).toString(16).padStart(8, "0")}`, sha384: sha384(bytes), data: bytes.toString("base64") },
    };
  });
}

describe("trimScreens keeps images for the last N steps only (#3519)", () => {
  it("keeps three images out of five with N = 3, and digest placeholders for the rest", () => {
    const history = steps(5);
    const out = trimScreens(history, 3);
    expect(out.map((s) => s.screen?.kind)).toEqual(["placeholder", "placeholder", "image", "image", "image"]);
    expect(out.slice(2)).toEqual(history.slice(2));
    for (const [i, entry] of out.slice(0, 2).entries()) {
      const original = history[i]!.screen!;
      expect(entry.text).toBe(history[i]!.text);
      expect(entry.step).toBe(history[i]!.step);
      expect(entry.screen).toEqual({
        kind: "placeholder", viewId: original.viewId, sha384: original.sha384, text: placeholderText(entry.step, original.viewId, original.sha384),
      });
      const text = entry.screen?.kind === "placeholder" ? entry.screen.text : "";
      expect(text).toContain(original.viewId);
      expect(text).toContain(original.sha384);
      expect(entry.screen).not.toHaveProperty("data");
    }
  });

  it("defaults to three, can be set to one, and refuses anything outside 1 to the hard limit", () => {
    expect(DEFAULT_SCREEN_IMAGES).toBe(3);
    expect(trimScreens(steps(5)).filter((s) => s.screen?.kind === "image")).toHaveLength(3);
    expect(trimScreens(steps(5), 1).map((s) => s.screen?.kind)).toEqual(["placeholder", "placeholder", "placeholder", "placeholder", "image"]);
    expect(trimScreens(steps(9), MAX_SCREEN_IMAGES).filter((s) => s.screen?.kind === "image")).toHaveLength(MAX_SCREEN_IMAGES);
    for (const bad of [0, -1, 1.5, Number.NaN, MAX_SCREEN_IMAGES + 1, Number.POSITIVE_INFINITY]) {
      expect(() => trimScreens(steps(2), bad)).toThrow(RangeError);
    }
  });

  it("counts steps with an image, not all steps, and leaves notes and earlier placeholders alone", () => {
    const [a, b, c] = steps(3);
    const note: ScreenStep = { step: 9, text: unchangedNote(3) };
    const trimmed = trimScreens([a!, b!, c!], 1);
    const history = [...trimmed, note, { ...c!, step: 10 }];
    const out = trimScreens(history, 2);
    expect(out.map((s) => s.screen?.kind)).toEqual(["placeholder", "placeholder", "image", undefined, "image"]);
    expect(out[0]).toBe(trimmed[0]);
    expect(out[3]).toBe(note);
  });

  it("does not change the history it is given", () => {
    const history = steps(5);
    const before = JSON.stringify(history);
    trimScreens(history, 1);
    expect(JSON.stringify(history)).toBe(before);
    expect(trimScreens([], 3)).toEqual([]);
  });
});

describe("shouldSendImage skips only an exact digest match for the same window (#3519)", () => {
  const first = pngLike(1);
  const base: SentImage = { windowId: "w1", sha384: sha384(first), step: 2 };

  it("always sends the first look", () => {
    const decision = shouldSendImage(null, { windowId: "w1", sha384: sha384(first), step: 1 });
    expect(decision).toEqual({ send: true, reason: "first_look", next: { windowId: "w1", sha384: sha384(first), step: 1 } });
  });

  it("skips an identical digest with a note naming the step it was sent, and keeps the old base", () => {
    const decision = shouldSendImage(base, { windowId: "w1", sha384: sha384(Buffer.from(first)), step: 5 });
    expect(decision).toEqual({ send: false, reason: "unchanged", note: unchangedNote(2), next: base });
    expect(unchangedNote(2)).toBe("[screen unchanged since step 2]");
  });

  it("sends when any single byte changes", () => {
    for (const at of [0, 1000, first.length - 1]) {
      const changed = Buffer.from(first);
      changed[at] = changed[at]! ^ 0x01;
      const decision = shouldSendImage(base, { windowId: "w1", sha384: sha384(changed), step: 3 });
      expect(decision.send).toBe(true);
      expect(decision.reason).toBe("changed");
      expect(decision.next).toEqual({ windowId: "w1", sha384: sha384(changed), step: 3 });
    }
  });

  it("skips when only the accessibility tree changed: the tree is never read", () => {
    const look = { windowId: "w1", sha384: sha384(first), step: 4, tree: { nodes: [{ nodeId: "1", name: { value: "a new dialog" } }], complete: true } };
    expect(shouldSendImage(base, look)).toMatchObject({ send: false, reason: "unchanged" });
  });

  it("sends after a reset, a window change or a request, even when the image is identical", () => {
    const same = { windowId: "w1", sha384: base.sha384, step: 6 };
    expect(shouldSendImage(base, same, { reset: true }).reason).toBe("reset");
    expect(shouldSendImage(base, same, { requested: true }).reason).toBe("requested");
    expect(shouldSendImage(base, { ...same, windowId: "w2" }).reason).toBe("window_changed");
    expect(shouldSendImage(base, same, { reset: false, requested: false }).send).toBe(false);
  });

  it("sends when either digest is not a well-formed sha384, rather than guess", () => {
    const short = base.sha384.slice(0, 64);
    expect(shouldSendImage({ ...base, sha384: short }, { windowId: "w1", sha384: short, step: 3 }).reason).toBe("digest_unreadable");
    expect(shouldSendImage(base, { windowId: "w1", sha384: base.sha384.toUpperCase(), step: 3 }).reason).toBe("digest_unreadable");
    expect(shouldSendImage({ ...base, sha384: "" }, { windowId: "w1", sha384: "", step: 3 }).send).toBe(true);
  });
});
