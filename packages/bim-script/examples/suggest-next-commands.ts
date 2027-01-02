/**
 * Suggest your likely next commands from your own recent saves (#5283).
 *
 * Read-only: it saves nothing. `history.nextCommands` reads the branch's
 * last 100 saves (`reads: { undo: true }`), keeps only your own (no undo
 * steps, no revisions an undo took back) and ranks what came next after
 * your last three commands, then two, then one, then plain frequency. Each
 * suggestion says which context it matched and how often. It returns command
 * types and counts only, never anyone's id or name.
 *
 * A fresh model has no saves of yours yet, so the script also ranks a small
 * synthetic sample of sheet-setup sessions, to show the back-off and the
 * evidence. Pick "mine" to rank only your own history.
 *
 * Read-only start: npm run example -- suggest-next-commands --showcase
 */
import { defineScript, history } from "@permitzip/bim-script";

/** Synthetic sessions of command types, oldest first: three sheet set-ups and two level edits. */
const SAMPLE: readonly (readonly string[])[] = [
  ["create_view", "create_sheet", "place_viewport", "create_text_note"],
  ["create_view", "create_sheet", "place_viewport", "create_text_note"],
  ["create_view", "create_sheet", "place_viewport", "move_viewport"],
  ["create_level", "update_level"],
  ["create_level", "create_view", "create_sheet"],
];

export default defineScript({
  kind: "layout",
  reads: { undo: true },
  notes: { publicNote: "Suggest the next command from the caller's own recent saves, and from a synthetic sample." },
  parameters: {
    source: {
      type: "choice", label: "History", default: "both",
      choices: [
        { value: "both", label: "My saves and the synthetic sample" },
        { value: "mine", label: "Only my own saves" },
      ],
    },
    k: { type: "number", label: "Suggestions", integer: true, min: 1, max: 10, default: 3 },
  },
  run(ctx, { source, k }) {
    const mine = history.nextCommands(ctx, { k });
    ctx.report("Suggested next from your saves", {
      context: mine.context,
      learnedFrom: { sessions: mine.sessions, commands: mine.commands },
      ...(mine.reason ? { reason: mine.reason } : {}),
      suggestions: mine.suggestions.map((s) => ({ rank: s.rank, command: s.command, order: s.order, evidence: s.evidence })),
    });
    if (source === "mine") return;
    // The last session ends create_view → create_sheet: order 3 (create_level → create_view → create_sheet) was never
    // followed, so it backs off to order 2, which saw place_viewport 3 of 3 times.
    const sample = history.nextCommands(ctx, { sessions: SAMPLE, k });
    ctx.report("Suggested next from the synthetic sample", {
      context: sample.context,
      tried: sample.tried,
      suggestions: sample.suggestions,
    });
  },
});
