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
  readonly apply: ToolBody | null;
}

export async function runScriptThroughTools(call: CallTool, modelId: string, source: string): Promise<ScriptFlowResult> {
  const script = { source, reads: declaredReads(source) };
  const checked = await call("bim_check_output", { script });
  const findings = Array.isArray(checked.findings) ? (checked.findings as unknown[]) : [];
  const preview = await call("bim_run_script", { model_id: modelId, script });
  const status = String(preview.status ?? "");
  const applyWith = preview.apply_with as { args?: ToolBody } | undefined;
  let apply: ToolBody | null = null;
  if (status === "previewed" && applyWith?.args) apply = await call("bim_apply_output", applyWith.args);
  return { findings, status, label: String(preview.label ?? ""), preview, applied: apply ? String(apply.status ?? "") : null, apply };
}
