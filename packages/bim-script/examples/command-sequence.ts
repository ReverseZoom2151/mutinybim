// SPDX-License-Identifier: Apache-2.0
/**
 * Your own command history as sessions (#5283).
 *
 * history.commandSequence reads the saves the history read (reads.undo) gave
 * gave it, keeps only your own, leaves out undo steps and the saves they took
 * back, folds repeats in a row into one step with a count, and starts a new
 * session when the editor or agent session changes or after a long gap. It
 * runs here, on history you can already read: nothing is stored or sent, and
 * no one else's id, name or session comes out.
 *
 * Use a disposable Showcase (sheet E-001). "inspect" (the default) saves
 * nothing and reports your sessions. "rename" renames the Undo exercise wall
 * view and "restore" names it back: save "rename" twice and "restore" once,
 * then inspect. The last session reads one step of two renames, then one
 * restore, each with the seconds since the step before.
 *
 * Read-only start: npm run example -- command-sequence --showcase
 */
import { defineScript, history } from "@permitzip/bim-script";

const view = "view-undo-phase-review";
const original = "Undo exercise wall";

export default defineScript({
  kind: "layout",
  reads: { ids: ["view-undo-phase-review", "sheet-e001"], undo: true },
  notes: { publicNote: "Read your own recent saves as sessions of commands, or rename a Showcase view to add to them." },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "inspect",
      choices: [
        { value: "inspect", label: "Report your own command sessions" },
        { value: "rename", label: "Save a change: rename the Undo exercise wall view" },
        { value: "restore", label: "Save a change: name the view back" },
      ],
    },
    gapMinutes: { type: "number", label: "Start a new session after a gap of (minutes)", integer: true, min: 1, max: 10080, default: 30 },
  },
  run(ctx, { step, gapMinutes }) {
    if (step !== "inspect") {
      if (ctx.model.find(view)?.kind !== "view") throw new Error("Use a disposable copy of the Showcase model.");
      if (step === "rename") {
        ctx.edit({ type: "rename_view", viewId: view, name: `${original} (Rev ${ctx.model.revision})` });
        ctx.label("Rename the exercise view");
      } else {
        ctx.edit({ type: "rename_view", viewId: view, name: original });
        ctx.label("Name the exercise view back");
      }
      return;
    }
    const sequence = history.commandSequence(ctx, { gapMinutes });
    ctx.report(sequence.saves === 0 ? "No saves of yours in the history read" : `Your last ${sequence.saves} saves`, {
      sessions: sequence.sessions.length,
      leftOut: sequence.leftOut,
      fromRevision: sequence.fromRevision,
      // The newest sessions, each step a command with its count and the gap before it.
      latest: sequence.sessions.slice(-3).map((s) => ({
        startedBy: s.startedBy,
        startedAt: s.startedAt,
        saves: s.saves,
        steps: s.steps.map((st) => ({ command: st.command, ...(st.label ? { label: st.label } : {}), count: st.count, gapSeconds: st.gapSeconds })),
      })),
    });
  },
});
