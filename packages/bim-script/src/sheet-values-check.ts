// SPDX-License-Identifier: Apache-2.0

/**
 * No sheet values typed into generators. A script marked `// @sheet-values`
 * builds from drawing sheets, so every size and position in it should come
 * from a read: a reviewed reference measurement, `ctx.read`, the model, or
 * a parameter the person sets. A number typed into the code can't be traced
 * back to a sheet, and a revised sheet changes nothing it built.
 *
 * Warn about nonzero numeric literals and unrecognized sheet reads.
 */

export type SheetValueWarningCode = "typed_sheet_value" | "unread_sheet";

export interface SheetValueWarning {
  readonly line: number;
  readonly rule: "sheet_values";
  readonly code: SheetValueWarningCode;
  readonly message: string;
}

export const SHEET_VALUES_MARKER = "@sheet-values";

/** The check is advisory. It recognizes direct source patterns, never executes a script or proves a sheet was current. */
const MARKER_RE = /^\/\/\s*@sheet-values\b(.*)$/;
const ASSUMED_RE = /^\/\/\s*ASSUMED\s*:\s*\S/;
const NUMBER = /^(?:\d|\.\d)/;

// Tokenize once so a block comment, a label or a URL cannot disguise a literal
// or create a marker. Retain the source lines across multiline calls and CRLF.
const TOKENS = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`|[a-zA-Z_$][\w$]*|0(?:[xX][\da-fA-F_]+|[bB][01_]+|[oO][0-7_]+)|(?:\d[\d_]*(?:\.[\d_]*)?|\.[\d_]+)(?:[eE][+-]?[\d_]+)?|===?|[^\s]/g;

interface Token { text: string; line: number }

/** Direct model/read calls and measurement or sheet selectors. A prose mention isn't a read. */
function readLabel(prefix: string, value: string): string | undefined {
  if (!/^["'`]/.test(value)) return;
  if (!/(?:ctx\.model\.(?:get|find)\(|ctx\.read\(|\.(?:label|number|sheetNumber)===?)$/.test(prefix)) return;
  return value.slice(1, -1).split(/\s/)[0];
}

export function sheetValueWarnings(source: string): SheetValueWarning[] {
  if (!source.includes(SHEET_VALUES_MARKER)) return [];
  const tokens: Token[] = [];
  const sheets = new Map<string, number>();
  const assumed = new Set<number>();
  let marked = false;
  let line = 1;
  let cursor = 0;
  for (const match of source.matchAll(TOKENS)) {
    const text = match[0];
    const start = match.index!;
    while (cursor < start) if (source[cursor++] === "\n") line++;
    if (text.startsWith("/*")) continue;
    if (!text.startsWith("//")) {
      tokens.push({ text, line });
      continue;
    }
    const marker = MARKER_RE.exec(text);
    const alone = tokens[tokens.length - 1]?.line !== line;
    if (alone && marker) {
      marked = true;
      for (const sheet of marker[1]!.split(/[\s,;]+/).filter(Boolean)) if (!sheets.has(sheet)) sheets.set(sheet, line);
    }
    if (ASSUMED_RE.test(text)) assumed.add(alone ? line + 1 : line);
  }
  if (!marked) return [];

  const typed = new Map<number, string[]>();
  const by = (i: number) => tokens[i]?.text ?? "";
  for (const [i, token] of tokens.entries()) {
    const { line, text } = token;
    const prefix = tokens.slice(Math.max(0, i - 6), i).map(t => t.text).join("");
    const label = readLabel(prefix, text);
    if (label) sheets.delete(label);
    if (!NUMBER.test(text) || !Number(text.replaceAll("_", "")) || assumed.has(line)) continue;
    // A parameter's default is visible and editable. Exempt only its value.
    const j = by(i - 1) === "-" || by(i - 1) === "+" ? i - 1 : i;
    const quantity = by(j - 4) === "units" && by(j - 3) === "." && by(j - 1) === "(";
    const before = quantity ? j - 4 : j;
    if (by(before - 2) === "default" && by(before - 1) === ":") continue;
    const raw = j === i ? text : by(j) + text;
    const description = quantity ? "units." + by(j - 2) + "(" + raw + ")" : by(j - 1) === ":" ? by(j - 2) + ": " + raw : raw;
    const values = typed.get(line) ?? [];
    values.push(description);
    typed.set(line, values);
  }
  const warnings: SheetValueWarning[] = [];
  for (const [sheet, line] of sheets) warnings.push({
    line, rule: "sheet_values", code: "unread_sheet",
    message: "No direct read or measurement selector found for sheet " + sheet + ". Check the source and verify the pinned read.",
  });
  for (const [line, values] of typed) warnings.push({
    line, rule: "sheet_values", code: "typed_sheet_value",
    message: "Line " + line + " types " + values.join(", ") + " into a script marked @sheet-values. Use a reviewed read or a parameter, or mark the line // ASSUMED: <source>.",
  });
  return warnings.sort((a, b) => a.line - b.line);
}
