/**
 * One script through the core tools, the way an agent does it:
 * bim_check_output → bim_run_script (a preview) → bim_apply_output.
 * Used to seed a model with a setup script and by the built-in reference
 * agent. It needs only a way to call a tool, so it imports nothing heavy.
 */

export type ToolBody = Record<string, unknown>;
export type CallTool = (name: string, args: ToolBody) => Promise<ToolBody>;

/** A tool answer's first text block: parsed when it is JSON, else `{ message }`. */
export function toolBody(result: unknown): ToolBody {
  const text = (result as { content?: { text?: string }[] } | null)?.content?.[0]?.text ?? "";
  if (text.trimStart().startsWith("{")) {
    try {
      return JSON.parse(text) as ToolBody;
    } catch {
      return { message: text };
    }
  }
  return { message: text };
}

/** The `reads` a script declares in its defineScript call, as plain JSON (the server checks them). */
export function declaredReads(source: string): unknown {
  const m = /reads:\s*(\{[^}]*\})/.exec(source);
  if (!m?.[1]) throw new Error("The script declares no reads ({ levels: true } at least).");
  return JSON.parse(m[1].replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":'));
}

export interface ScriptFlowResult {
  readonly findings: readonly unknown[];
  /** The preview's status: "previewed", "reported" (no edits, only reports), "stopped", "has_issues"... */
  readonly status: string;
  readonly label: string;
  readonly preview: ToolBody;
  /** The apply's status ("saved") when the preview could be applied; null when nothing was applied. */
  readonly applied: string | null;
  /** The tool that landed it: bim_apply_output (edits to the model) or bim_save_part_type (part types to the firm library). */
  readonly applyTool: string | null;
  readonly apply: ToolBody | null;
}

/** The library entry a part script is saved under when the preview leaves `save_as` for the caller to fill. */
export interface SaveAs {
  readonly key: string;
  readonly name: string;
  readonly version: string;
}

/**
 * The call that lands a preview, as an agent makes it: the tool `apply_with`
 * names (bim_apply_output by default) with its args unchanged, except that a
 * part script's `save_as` placeholder is filled in. Null when nothing can land.
 */
export function landingCall(preview: ToolBody, saveAs: SaveAs | null): { readonly tool: string; readonly args: ToolBody } | null {
  if (String(preview.status ?? "") !== "previewed") return null;
  const applyWith = preview.apply_with as { tool?: unknown; args?: ToolBody } | undefined;
  if (!applyWith?.args) return null;
  const tool = typeof applyWith.tool === "string" ? applyWith.tool : "bim_apply_output";
  const args = { ...applyWith.args };
  if (args.save_as !== undefined && saveAs) args.save_as = { ...saveAs };
  return { tool, args };
}

/** `previewOnly`: stop at the preview, as an agent does when the person asked to see it before it is saved. */
export async function runScriptThroughTools(call: CallTool, modelId: string, source: string, saveAs: SaveAs | null = null, previewOnly = false): Promise<ScriptFlowResult> {
  const script = { source, reads: declaredReads(source) };
  const checked = await call("bim_check_output", { script });
  const findings = Array.isArray(checked.findings) ? (checked.findings as unknown[]) : [];
  const preview = await call("bim_run_script", { model_id: modelId, script });
  const status = String(preview.status ?? "");
  const landing = previewOnly ? null : landingCall(preview, saveAs);
  const apply = landing ? await call(landing.tool, landing.args) : null;
  return { findings, status, label: String(preview.label ?? ""), preview, applied: apply ? String(apply.status ?? "") : null, applyTool: landing?.tool ?? null, apply };
}
