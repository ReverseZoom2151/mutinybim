// SPDX-License-Identifier: Apache-2.0
//
// Source checks that prove they can fail (#3514). Each rule carries its own must-catch and must-pass lines, and the
// self-test runs the same `flags` function the real scan runs, never a copy. A rule that misses a must-catch line,
// flags a must-pass line or has no fixtures fails, and so does a scan that finds nothing to read. Every finding names
// the file and line. Test-only: nothing in src imports this, and it is not exported from the package.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface SourceRule {
  readonly id: string;
  /** What the rule protects, for the failure message. */
  readonly why: string;
  /** True when one source line breaks the rule. The self-test and the real scan both call this. */
  readonly flags: (line: string) => boolean;
  readonly mustCatch: readonly string[];
  readonly mustPass: readonly string[];
}

export interface SourceFile {
  /** Repository-relative path with forward slashes, as findings print it. */
  readonly path: string;
  readonly text: string;
}

export interface RuleRun {
  /** The rule itself is broken, or there was nothing to scan. */
  readonly problems: readonly string[];
  /** `file:line: [rule] text` for every line the rule flags. */
  readonly findings: readonly string[];
}

/** Problems with the rule's own fixtures. Empty means it caught every must-catch line and left every must-pass line. */
export function selfTest(rule: SourceRule): string[] {
  const problems: string[] = [];
  if (rule.mustCatch.length === 0) problems.push(`[${rule.id}] has no must-catch lines, so it cannot show that it fails`);
  if (rule.mustPass.length === 0) problems.push(`[${rule.id}] has no must-pass lines, so it cannot show that it passes`);
  for (const line of rule.mustCatch) if (!rule.flags(line)) problems.push(`[${rule.id}] missed a must-catch line: ${line}`);
  for (const line of rule.mustPass) if (rule.flags(line)) problems.push(`[${rule.id}] flagged a must-pass line: ${line}`);
  return problems;
}

/** Every flagged line in the files, as `file:line: [rule] text`. */
export function scan(rule: SourceRule, files: readonly SourceFile[]): string[] {
  return files.flatMap((file) => file.text.split(/\r?\n/).flatMap((line, index) =>
    rule.flags(line) ? [`${file.path}:${index + 1}: [${rule.id}] ${line.trim()}`] : []));
}

/** Self-test first, then the real scan. Finding no files, or only empty ones, is a problem, not a pass. */
export function runRule(rule: SourceRule, files: readonly SourceFile[]): RuleRun {
  const problems = selfTest(rule);
  if (problems.length > 0) return { problems, findings: [] };
  if (!files.some((file) => file.text.trim().length > 0)) return { problems: [`[${rule.id}] found nothing to scan`], findings: [] };
  return { problems: [], findings: scan(rule, files) };
}

const REPO = path.resolve(__dirname, "../../..");

/** The package's runtime sources: every .ts and .tsx file under packages/bim-computer-use/src. */
export function packageSources(): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) out.push(readSource(full));
    }
  };
  walk(path.join(REPO, "packages/bim-computer-use/src"));
  return out;
}

export function readSource(full: string): SourceFile {
  return { path: path.relative(REPO, full).split(path.sep).join("/"), text: readFileSync(full, "utf8") };
}

// ── No press by label ──────────────────────────────────────────────────────────────────────────────────────────────
//
// Controls are pressed only by a ref from the current look, chosen by the agent and passed through policy. A line is
// flagged when a string, template or regex literal holds an approval word AND the same line reads a control's label
// or text, uses a text locator, or presses something. Text patterns see one line: a word list kept in a constant on
// another line is not caught (an open question on #3514 asks whether this should become an ESLint rule).

const APPROVAL_WORD = /\b(?:approv\w*|appl(?:y|ies|ied|ying)|accept\w*|confirm\w*|ok(?:ay)?|continu\w*|agree\w*|sign(?:s|ed|ing)?|allow\w*|submit\w*|purchas\w*)\b/i;
const STRING_LITERAL = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const REGEX_LITERAL = /(?:^|[=(,:[!&|?{};>]|\breturn)\s*\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+)\/[dgimsuyv]*/g;
const READS_LABEL = /\.(?:name|label|labels|text|innerText|textContent|title|ariaLabel|accessibleName)\b|\b(?:name|label|text|title)\s*:|aria-label/;
const TEXT_LOCATOR = /\bgetBy(?:Text|Label|Role|Title|AltText|PlaceholderText)\b|:has-text\(|:text\(|["'`]text=|contains\(\s*(?:text\(\)|\.)/;
const PRESSES = /\b(?:click|dblclick|press|tap|invoke|activate|submit|dispatchEvent)\w*\s*\(/i;

function literalHoldsApprovalWord(line: string): boolean {
  for (const match of line.matchAll(STRING_LITERAL)) if (APPROVAL_WORD.test(match[2] ?? "")) return true;
  for (const match of line.matchAll(REGEX_LITERAL)) if (APPROVAL_WORD.test(match[1] ?? "")) return true;
  return false;
}

export const NO_PRESS_BY_LABEL: SourceRule = {
  id: "no-press-by-label",
  why: "a control chosen by its label could click straight through an approval card or licence prompt that lacks its marker",
  flags: (line) => literalHoldsApprovalWord(line) && (READS_LABEL.test(line) || TEXT_LOCATOR.test(line) || PRESSES.test(line)),
  mustCatch: [
    `const target = nodes.find((node) => /^(ok|confirm|continue|apply)$/i.test(node.name));`,
    `if (["OK", "Confirm", "Continue"].includes(control.label)) await control.click();`,
    `await page.getByRole("button", { name: "Approve" }).click();`,
    `await page.getByText("I agree").click();`,
    `await page.click('button:has-text("Apply")');`,
    `await driver.press("text=Continue");`,
    `const ok = buttons.filter((b) => b.textContent?.trim() === "Accept all");`,
    `await driver.click(\`//button[contains(., 'Submit')]\`);`,
    `if (node.innerText.toLowerCase().startsWith("sign")) await node.click();`,
    `const buy = tree.nodes.find((n) => n.accessibleName === "Purchase");`,
    `return /allow|accept/i.test(element.title);`,
    `await invoke(dialog, "Okay");`,
  ],
  mustPass: [
    `await driver.click(look.refs[choice.ref]);`,
    `return refuse("host_not_allowed", "the host is not on this session's allowed list");`,
    `if (!root) continue;`,
    `return { ok: true, sha384: entry.sha384 };`,
    `await client.send("Page.handleJavaScriptDialog", { accept: false }, sessionId);`,
    `await client.send("Fetch.continueRequest", { requestId: parsed.data.requestId }, sessionId);`,
    `const named = nodes.filter((node) => node.role === "button" && node.name.length > 0);`,
    `const decision = onNewTarget(parsed.data.targetInfo.url, options.allowedHosts);`,
    `export const ACTIONS = ["look", "read", "click", "type", "key", "scroll", "wait"] as const;`,
    `options.onEvent({ kind: "refusal", refusal: refuse("download_refused", "downloads are not allowed") });`,
    `const label = node.name ?? "(no name)";`,
    `if (!policy.allowedHosts.includes(host.value)) return refuse("host_not_allowed", "the page is not on an allowed host");`,
  ],
};

// ── Slice 1's own guards, moved here so they self-test too ─────────────────────────────────────────────────────────

export const NO_MCP_TOOL: SourceRule = {
  id: "no-mcp-tool",
  why: "bim-computer-use adds no MCP tool (#3449); the core pack stays at ten",
  flags: (line) => /\.(?:registerTool|tool)\(\s*["'`]/.test(line),
  mustCatch: [`server.registerTool("bim_screen_look", schema, handler);`, `mcp.tool('click', {}, run);`, "server.tool(`type`, {}, run);"],
  mustPass: [`const tool = pickTool(name);`, `// no tool is registered here`, `tools.push(describeTool(entry));`],
};

export const NO_INPUT_DOMAINS: SourceRule = {
  id: "no-input-domains",
  why: "slice 1 never types, clicks or reads cookies or storage",
  flags: (line) => /["'](?:Input|Network|Storage)\.[A-Za-z]+["']/.test(line),
  mustCatch: [`await client.send("Input.dispatchMouseEvent", event);`, `"Network.getCookies",`, `send('Storage.getCookies', {})`],
  mustPass: [`"Page.navigate",`, `"Fetch.continueRequest",`, `// Input stays off: see RUNNER_METHODS`, `const network = "offline";`],
};

export const SOURCE_RULES: readonly SourceRule[] = [NO_PRESS_BY_LABEL, NO_MCP_TOOL, NO_INPUT_DOMAINS];
