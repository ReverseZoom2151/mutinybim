// SPDX-License-Identifier: Apache-2.0
//
// The #3447 checks, as pure functions over a look. Each answers pass, fail or unknown (#3498): a check that claims
// something is absent ("no unnamed control") passes only on a complete look, and an unreadable value is never a pass.

import { type CheckStatus } from "../evidence";
import { type AxTree } from "../cdp/browser";
import { type ControlSnapshot, type InlineColour, type PaperSnapshot } from "./page-scripts";

export type CheckId = "unnamed-controls" | "control-contrast" | "colour-source" | "paper-black-on-white";

export interface Finding {
  readonly testid: string | null;
  readonly what: string;
}

export interface CheckResult {
  readonly id: CheckId;
  readonly status: CheckStatus;
  readonly summary: string;
  readonly findings: readonly Finding[];
  /** What this check could not read, when its status is unknown or it saw only part of the page. */
  readonly notRead?: string;
}

const MAX_FINDINGS = 50;
const cap = (findings: Finding[]) => findings.slice(0, MAX_FINDINGS);

/** Roles a person can operate. A node with one of them and no accessible name is a finding. */
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "button", "link", "checkbox", "radio", "textbox", "searchbox", "combobox", "listbox", "menuitem", "menuitemcheckbox",
  "togglebutton", "popupbutton", "comboboxselect", "comboboxmenubutton", "listboxoption", "textfield", "colorwell", "date", "datetime", "inputtime",
  "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem", "option",
]);

export function checkUnnamedControls(tree: AxTree): CheckResult {
  const findings: Finding[] = [];
  let unreadable = 0;
  for (const node of tree.nodes) {
    if (node.ignored === true) continue;
    const raw = node.role?.value;
    if (typeof raw !== "string" || !raw.trim()) { unreadable++; continue; }
    const role = raw.toLowerCase();
    if (!INTERACTIVE_ROLES.has(role)) continue;
    const name = node.name?.value;
    if (name === undefined || typeof name !== "string") {
      unreadable += 1;
      continue;
    }
    if (name.trim() === "") findings.push({ testid: null, what: `a ${role} with no accessible name (node ${node.nodeId})` });
  }
  if (findings.length) {
    return { id: "unnamed-controls", status: "fail", summary: `${findings.length} control(s) have no accessible name`, findings: cap(findings), ...(tree.complete ? {} : { notRead: `the tree was cut short (${tree.stopReason}); more may exist` }) };
  }
  if (!tree.complete) return { id: "unnamed-controls", status: "unknown", summary: "the accessibility tree was cut short, so absence cannot be shown", findings: [], notRead: `stop reason ${tree.stopReason}` };
  if (!tree.nodes.some(node => !node.ignored && node.role?.value !== "RootWebArea") || tree.total !== tree.nodes.length)
    return { id: "unnamed-controls", status: "unknown", summary: "the tree is empty or incomplete", findings: [], notRead: "missing nodes" };
  if (unreadable) return { id: "unnamed-controls", status: "unknown", summary: `${unreadable} control name(s) or role(s) could not be read`, findings: [], notRead: "names missing from the tree" };
  return { id: "unnamed-controls", status: "pass", summary: "every control in the accessibility tree has a name", findings: [] };
}

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: readonly [number, number, number]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

export function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG 2 AA: 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold). */
export const requiredContrast = (fontSize: number, fontWeight: number) => (fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5);

export function checkControlContrast(controls: readonly ControlSnapshot[], capped: boolean): CheckResult {
  const findings: Finding[] = [];
  let unknownCount = 0;
  for (const control of controls) {
    if (!control.fg || control.fgAlpha === null || control.fgAlpha < 0.999 || control.bg.state !== "known") {
      unknownCount += 1;
      continue;
    }
    const ratio = contrastRatio(control.fg, control.bg.rgb);
    const need = requiredContrast(control.fontSize, control.fontWeight);
    if (ratio < need) findings.push({ testid: control.testid, what: `${control.tag} text contrast ${ratio.toFixed(2)}:1, needs ${need}:1` });
  }
  const notRead = [unknownCount ? `${unknownCount} control(s) over an image, a translucent text colour or an unreadable colour` : "", capped ? "the control list was capped" : ""].filter(Boolean).join("; ");
  if (findings.length) return { id: "control-contrast", status: "fail", summary: `${findings.length} of ${controls.length} visible controls are below the contrast they need`, findings: cap(findings), ...(notRead ? { notRead } : {}) };
  if (controls.length === 0) return { id: "control-contrast", status: "unknown", summary: "no visible control with text was found", findings: [], notRead: "nothing to measure" };
  if (notRead) return { id: "control-contrast", status: "unknown", summary: `the ${controls.length - unknownCount} controls measured pass; some could not be measured`, findings: [], notRead };
  return { id: "control-contrast", status: "pass", summary: `all ${controls.length} visible controls with text meet WCAG AA contrast`, findings: [] };
}

/** The largest a data swatch may be, in CSS pixels, each way. */
export const DATA_SWATCH_MAX_PX = 24;
const BACKGROUND_PROPS = new Set(["background", "background-color"]);

/**
 * A decorative data swatch: a small dot or chip, hidden from assistive tech and holding no text, whose only literal
 * colour is its background. It shows a colour the person chose for their model (a work group's colour, say), which is
 * data, not a theme breach. Anything else with a literal colour is still a finding.
 */
export function isDataSwatch(item: InlineColour): boolean {
  const el = item.element;
  return !!el && el.ariaHidden && !el.hasText && el.width <= DATA_SWATCH_MAX_PX && el.height <= DATA_SWATCH_MAX_PX
    && el.props.length > 0 && el.props.every((prop) => BACKGROUND_PROPS.has(prop));
}

export function checkColourSource(inline: readonly InlineColour[], capped: boolean): CheckResult {
  const swatches = inline.filter(isDataSwatch);
  const findings = inline.filter((item) => !isDataSwatch(item)).map((item) => ({ testid: item.testid, what: `${item.tag} sets ${item.prop} to a colour that is not a --mutiny-* variable` }));
  // Neither a pass nor a fail for them: each is named, so a reader sees what was left alone.
  const named = [...new Set(swatches.map((item) => `${item.testid ?? "(no testid)"} ${item.tag} ${item.prop}`))];
  const dataColours = named.length ? `data colour (not checked): ${named.slice(0, MAX_FINDINGS).join(", ")}${named.length > MAX_FINDINGS ? `, and ${named.length - MAX_FINDINGS} more` : ""}` : "";
  const notRead = (...parts: string[]) => {
    const text = [...parts, dataColours].filter(Boolean).join("; ");
    return text ? { notRead: text } : {};
  };
  if (findings.length) return { id: "colour-source", status: "fail", summary: `${findings.length} inline colour(s) outside the sheet paper do not come from a --mutiny-* variable`, findings: cap(findings), ...notRead(capped ? "the styled-element list was capped" : "") };
  if (capped) return { id: "colour-source", status: "unknown", summary: "the styled-element list was capped, so absence cannot be shown", findings: [], ...notRead("styled-element cap") };
  const left = named.length ? `; ${named.length} data colour swatch(es) were not checked` : "";
  return { id: "colour-source", status: "pass", summary: `no inline colour outside the sheet paper bypasses the --mutiny-* variables${left}`, findings: [], ...notRead() };
}

export function checkPaper(paper: PaperSnapshot): CheckResult {
  if (paper.state !== "known") return { id: "paper-black-on-white", status: "unknown", summary: "no sheet paper was on the page", findings: [], notRead: "the sheet paper element was not found" };
  if (!paper.bg || paper.bgAlpha === null) return { id: "paper-black-on-white", status: "unknown", summary: "the paper colour could not be read", findings: [], notRead: "paper background" };
  const findings: Finding[] = [];
  const white = paper.bg.every((v) => v === 255) && paper.bgAlpha >= 0.999;
  if (!white) findings.push({ testid: "drawing-paper", what: `the paper is rgb(${paper.bg.join(", ")}), not white` });
  if (paper.nearWhite > 0) findings.push({ testid: "drawing-paper", what: `${paper.nearWhite} drawing text(s) are nearly white on the paper` });
  if (findings.length) return { id: "paper-black-on-white", status: "fail", summary: "the sheet paper is not black on white", findings };
  if (paper.texts === 0 || paper.unreadable > 0 || paper.textsCapped) return { id: "paper-black-on-white", status: "unknown", summary: "the paper is white; some drawing text could not be read", findings: [], notRead: `${paper.unreadable} unreadable text colour(s)${paper.textsCapped ? ", text list capped" : ""}` };
  return { id: "paper-black-on-white", status: "pass", summary: `the paper is white and none of its ${paper.texts} texts are nearly white`, findings: [] };
}
