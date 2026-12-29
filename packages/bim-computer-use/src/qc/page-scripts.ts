// SPDX-License-Identifier: Apache-2.0
//
// The package's own read-only page scripts. They run in a private isolated world (page script cannot see or change
// them) and only read: computed styles, boxes and a few attributes. They return no page text, only data-testid
// values, tags, roles, colours and sizes. Their replies are outside data, checked by the schemas below.

import { z } from "zod";

/** True once the editor says "All changes saved" and the sheet paper is on the page. */
export const READY_SCRIPT = `(() => {
  const chip = document.querySelector('[data-testid="building-model-save-state"]');
  const saved = !!chip && /All changes saved/.test(chip.textContent || "");
  const paper = !!document.querySelector('[data-testid="drawing-paper"]');
  const root = document.querySelector('[data-testid="building-model-root"]');
  const idle = root?.dataset.phase === "ready" && root.dataset.mutinyIdle !== "false";
  const scheme = root?.closest("[data-mutiny-scheme]")?.dataset.mutinyScheme;
  return { saved, paper, open: root?.dataset.open || "", idle, scheme: scheme || "" };
})()`;

export interface ReadyState {
  idle: boolean;
  scheme: string;
  open: string;
  saved: boolean;
  paper: boolean;
}
export const readyState: z.ZodType<ReadyState> = z.looseObject({ saved: z.boolean(), paper: z.boolean(), open: z.string(), scheme: z.string(), idle: z.boolean() });

/** Waits two frames and for fonts, so a capture is not taken mid-paint. */
export const SETTLE_SCRIPT = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return true;
})()`;

/** Collects what the contrast, colour-source and paper checks need. */
export const SNAPSHOT_SCRIPT = `(() => {
  const MAX_CONTROLS = 600, MAX_STYLED = 3000, MAX_TEXT = 3000;
  const parse = (c) => {
    const m = /^rgba?\\(([^)]+)\\)$/.exec((c || "").trim());
    if (!m) return null;
    const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map((v) => v.endsWith("%") ? Number(v.slice(0, -1)) / 100 : Number(v));
    if (p.length < 3 || !p.slice(0, 3).every(Number.isFinite)) return null;
    return [p[0], p[1], p[2], p.length > 3 && Number.isFinite(p[3]) ? p[3] : 1];
  };
  const paper = document.querySelector('[data-testid="drawing-paper"]');
  const outsidePaper = (el) => !paper || !paper.contains(el);
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  };
  // Composites translucent layers up to the first opaque one. A background image or gradient makes it unknown.
  const backgroundOf = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage && s.backgroundImage !== "none") return { state: "unknown", why: "background image" };
      const c = parse(s.backgroundColor);
      if (!c) return { state: "unknown", why: "unreadable colour" };
      if (c[3] > 0.001) layers.push(c);
      if (c[3] >= 0.999) {
        let rgb = layers.pop().slice(0, 3);
        while (layers.length) { const top = layers.pop(); rgb = rgb.map((v, i) => top[i] * top[3] + v * (1 - top[3])); }
        return { state: "known", rgb: rgb.map((v) => Math.round(v)) };
      }
    }
    return { state: "unknown", why: "no opaque background" };
  };
  // The element's own data-testid, or the nearest one around it, so a finding can be found again.
  const idOf = (el) => { const near = el.closest("[data-testid]"); return near ? near.getAttribute("data-testid") : null; };
  const controls = [];
  const selector = 'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="link"], [role="combobox"]';
  for (const el of document.querySelectorAll(selector)) {
    if (controls.length >= MAX_CONTROLS) break;
    if (!outsidePaper(el) || !visible(el)) continue;
    const hasText = (el.textContent || "").trim().length > 0 || ((el.value || "") + "").trim().length > 0 && el.type !== "password";
    if (!hasText) continue;
    const s = getComputedStyle(el);
    const fg = parse(s.color);
    controls.push({ testid: idOf(el), tag: el.tagName.toLowerCase(), role: el.getAttribute("role"), rect: rectOf(el),
      fg: fg ? fg.slice(0, 3).map((v) => Math.round(v)) : null, fgAlpha: fg ? fg[3] : null, bg: backgroundOf(el),
      fontSize: parseFloat(s.fontSize) || 0, fontWeight: parseInt(s.fontWeight, 10) || 400 });
  }
  const literal = /(#[0-9a-f]{3,8}\\b|\\brgba?\\(|\\bhsla?\\(|\\boklch\\(|\\boklab\\(|\\blab\\(|\\blch\\()/i;
  const colourProps = /^(color|background|background-color|border(-[a-z]+)*-color|border(-[a-z]+)?|outline(-color)?|fill|stroke|box-shadow|text-decoration-color|caret-color|accent-color)$/;
  const inline = [];
  let styledSeen = 0;
  for (const el of document.querySelectorAll("[style], svg [fill], svg [stroke]")) {
    if (!outsidePaper(el)) continue;
    if (styledSeen++ >= MAX_STYLED) break;
    const style = el.getAttribute("style") || "";
    const props = [];
    for (const decl of style.split(";")) {
      const at = decl.indexOf(":");
      if (at < 0) continue;
      const prop = decl.slice(0, at).trim().toLowerCase();
      const value = decl.slice(at + 1).replace(/var\\(--mutiny-[^)]*\\)/g, "");
      if (prop.startsWith("--") || !colourProps.test(prop)) continue;
      if (literal.test(value)) props.push(prop);
    }
    for (const attr of ["fill", "stroke"]) {
      const v = el.getAttribute(attr);
      if (v && literal.test(v)) props.push(attr);
    }
    if (!props.length) continue;
    // What decides whether this is a decorative data swatch (checks.ts): hidden from assistive tech, no text, its size,
    // and every literal colour on it. The rule itself lives in checkColourSource, not here.
    const r = el.getBoundingClientRect();
    const element = { ariaHidden: el.getAttribute("aria-hidden") === "true", hasText: (el.textContent || "").trim().length > 0,
      width: Math.round(r.width), height: Math.round(r.height), props };
    for (const prop of props) inline.push({ testid: idOf(el), tag: el.tagName.toLowerCase(), prop, element });
  }
  let paperState = { state: "absent" };
  if (paper) {
    const bg = parse(getComputedStyle(paper).backgroundColor);
    let texts = 0, nearWhite = 0, unreadable = 0;
    for (const t of paper.querySelectorAll("text")) {
      if (texts >= MAX_TEXT) break;
      texts++;
      const f = parse(getComputedStyle(t).fill);
      if (!f) { unreadable++; continue; }
      const lum = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const L = 0.2126 * lum(f[0]) + 0.7152 * lum(f[1]) + 0.0722 * lum(f[2]);
      if (f[3] > 0.05 && 1.05 / (L + 0.05) < 1.5) nearWhite++;
    }
    paperState = { state: "known", rect: rectOf(paper), bg: bg ? bg.slice(0, 3).map((v) => Math.round(v)) : null, bgAlpha: bg ? bg[3] : null, texts, nearWhite, unreadable, textsCapped: texts >= MAX_TEXT };
  }
  const toolbar = [...document.querySelectorAll('[role="toolbar"][data-testid="ribbon-commands"]')].find(visible);
  return { controls, controlsCapped: controls.length >= MAX_CONTROLS, inline, styledCapped: styledSeen > MAX_STYLED, paper: paperState,
    toolbarId: toolbar?.dataset.testid || null, toolbar: toolbar ? rectOf(toolbar) : null, viewport: { width: innerWidth, height: innerHeight } };
})()`;

const rect = z.looseObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const rgb = z.tuple([z.number(), z.number(), z.number()]);

export type Rect = z.infer<typeof rect>;

const background = z.union([
  z.looseObject({ state: z.literal("known"), rgb }),
  z.looseObject({ state: z.literal("unknown"), why: z.string() }),
]);

const control = z.looseObject({
  testid: z.string().nullable(),
  tag: z.string(),
  role: z.string().nullable(),
  rect,
  fg: rgb.nullable(),
  fgAlpha: z.number().nullable(),
  bg: background,
  fontSize: z.number(),
  fontWeight: z.number(),
});
export type ControlSnapshot = z.infer<typeof control>;

/** The element an inline colour is on. Absent, it is never taken for a data swatch. */
const styledElement = z.looseObject({ ariaHidden: z.boolean(), hasText: z.boolean(), width: z.number(), height: z.number(), props: z.array(z.string()) });
const inlineColour = z.looseObject({ testid: z.string().nullable(), tag: z.string(), prop: z.string(), element: styledElement.optional() });
export type InlineColour = z.infer<typeof inlineColour>;

const paper = z.union([
  z.looseObject({ state: z.literal("absent") }),
  z.looseObject({
    state: z.literal("known"), rect, bg: rgb.nullable(), bgAlpha: z.number().nullable(), texts: z.number(), nearWhite: z.number(), unreadable: z.number(), textsCapped: z.boolean(),
  }),
]);
export type PaperSnapshot = z.infer<typeof paper>;

export const pageSnapshot = z.looseObject({
  controls: z.array(control),
  controlsCapped: z.boolean(),
  inline: z.array(inlineColour),
  styledCapped: z.boolean(),
  paper,
  toolbarId: z.literal("ribbon-commands").nullable(),
  toolbar: rect.nullable(),
  viewport: z.looseObject({ width: z.number(), height: z.number() }),
});
export type PageSnapshot = z.infer<typeof pageSnapshot>;
