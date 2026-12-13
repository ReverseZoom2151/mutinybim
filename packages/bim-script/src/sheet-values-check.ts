// SPDX-License-Identifier: Apache-2.0

/**
 * No sheet values typed into generators. A script marked `// @sheet-values`
 * builds from drawing sheets, so every size and position in it should come
 * from a read: a reviewed reference measurement, `ctx.read`, the model, or
 * a parameter the person sets. A number typed into the code can't be traced
 * back to a sheet, and a revised sheet changes nothing it built.
 *
 * The check reads the source and runs nothing. In a marked script it flags
 * each length typed as a number (`units.ft(15)`, `offsetMm: 450`) on a line
 * that doesn't carry an `ASSUMED` comment saying where the value comes from,
 * and each sheet the marker names that nothing else in the script mentions.
 * A script without the marker is never flagged. Advisory: it warns, it
 * doesn't block a preview.
 */

export type SheetValueWarningCode = "typed_sheet_value" | "unread_sheet";

export interface SheetValueWarning {
  readonly line: number;
  readonly rule: "sheet_values";
  readonly code: SheetValueWarningCode;
  readonly message: string;
}

/** The marker: `// @sheet-values`, optionally followed by the sheets the script builds from (`M-101, M-102`). */
export const SHEET_VALUES_MARKER = "@sheet-values";

const MARKER_RE = /^\s*\/\/\s*@sheet-values\b(.*)$/;
const COMMENT_LINE_RE = /^\s*(\/\/|\*|\/\*)/;
/** A length typed into a units call: `units.ft(15)`, `units.mm(-450.5)`. */
const UNITS_LITERAL_RE = /\bunits\.([A-Za-z]+)\(\s*(-?\d+(?:\.\d+)?)\s*[,)]/g;
/** A millimetre field typed as a number: `offsetMm: 450`, `elevationMm: 3000`. */
const MM_FIELD_LITERAL_RE = /\b([A-Za-z]\w*Mm)\s*:\s*(-?\d+(?:\.\d+)?)\b/g;
const ASSUMED_RE = /\/\/.*\bASSUMED\b/;
/** A parameter's default is an input the person sees and sets when the script runs. */
const PARAMETER_DEFAULT_RE = /\bdefault\s*:/;

/** The line with string contents blanked, so a number inside a label or id isn't read as a value. */
function codeOf(line: string): string {
  const noStrings = line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (s) => `${s[0]}${" ".repeat(Math.max(0, s.length - 2))}${s[0]}`);
  const comment = noStrings.indexOf("//");
  return comment >= 0 ? noStrings.slice(0, comment) : noStrings;
}

/** The sheets a marker names: `M-101, M-102` or `M-101 M-102`. */
function sheetsOf(rest: string): string[] {
  return [...new Set(rest.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s.length > 0))];
}

/** Warnings for a script marked `// @sheet-values`; none for any other script. Runs no script code. */
export function sheetValueWarnings(source: string): SheetValueWarning[] {
  const lines = source.split("\n");
  const markerAt = lines.findIndex((l) => MARKER_RE.test(l));
  if (markerAt < 0) return [];
  const out: SheetValueWarning[] = [];
  const assumed = (i: number) => ASSUMED_RE.test(lines[i] ?? "") || (i > 0 && COMMENT_LINE_RE.test(lines[i - 1] ?? "") && /\bASSUMED\b/.test(lines[i - 1] ?? ""));

  lines.forEach((raw, i) => {
    if (COMMENT_LINE_RE.test(raw) || PARAMETER_DEFAULT_RE.test(raw) || assumed(i)) return;
    const code = codeOf(raw);
    const typed: string[] = [];
    for (const m of code.matchAll(UNITS_LITERAL_RE)) if (Number(m[2]) !== 0) typed.push(`units.${m[1]}(${m[2]})`);
    for (const m of code.matchAll(MM_FIELD_LITERAL_RE)) if (Number(m[2]) !== 0) typed.push(`${m[1]}: ${m[2]}`);
    if (typed.length === 0) return;
    const line = i + 1;
    out.push({
      line,
      rule: "sheet_values",
      code: "typed_sheet_value",
      message: `Line ${line} types ${typed.join(", ")} into a script marked ${SHEET_VALUES_MARKER}. Take ${typed.length === 1 ? "it" : "them"} from a read (a reviewed reference measurement, ctx.read, the model, or a parameter the person sets), or mark the line // ASSUMED: <where the value comes from>.`,
    });
  });

  const sheets = sheetsOf(MARKER_RE.exec(lines[markerAt] ?? "")?.[1] ?? "");
  const elsewhere = lines.filter((_, i) => i !== markerAt).join("\n");
  for (const sheet of sheets) {
    if (elsewhere.includes(sheet)) continue;
    out.push({
      line: markerAt + 1,
      rule: "sheet_values",
      code: "unread_sheet",
      message: `${SHEET_VALUES_MARKER} names sheet ${sheet}, and nothing else in the script mentions it: nothing has been read from it yet. Read the values from it, or take it off the list.`,
    });
  }
  return out.sort((a, b) => a.line - b.line);
}
