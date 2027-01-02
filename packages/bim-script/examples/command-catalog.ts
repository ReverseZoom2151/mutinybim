// SPDX-License-Identifier: Apache-2.0
/**
 * What each kernel command does. branches.commandCatalog lists every kernel
 * command with a verb class (create, modify, move, annotate, view-state, ...)
 * and the kind of thing it acts on (wall, space, sheet, level, ...). The rows
 * are the same for every model: they are data, not a guess.
 *
 * This script reads your own saved revisions on this branch
 * (branches.ownRevisions, which needs reads: { undo: true }) and labels each
 * with its verb and target, then counts your saves by verb. It reads only
 * your own history, changes nothing, and lists the catalog's verbs so an
 * empty history still says what the labels would be.
 *
 * Run locally with `npm run example -- command-catalog`.
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { undo: true },
  parameters: {},
  run(ctx) {
    ctx.label("Label my saved revisions by what their command does");
    const catalog = branches.commandCatalog(ctx);
    const byType = new Map(catalog.commands.map((row) => [row.type, row]));
    ctx.report("Verb classes", catalog.verbs.map((v) => `${v.verb}: ${v.meaning} (${v.commands} command${v.commands === 1 ? "" : "s"})`));
    ctx.report("For example", ["move_wall", "add_question", "set_view_crop", "create_text_note"].map((type) => {
      const row = byType.get(type);
      return row ? `${type}: ${row.verb} ${row.target}` : `${type}: not a kernel command`;
    }));

    const mine = branches.ownRevisions(ctx).slice(0, 20);
    if (mine.length === 0) {
      ctx.report("My saved revisions", "None in the history this run read.");
      return;
    }
    const labelled = mine.map((r) => {
      const row = byType.get(r.command);
      return { revision: r.revision, command: r.command, verb: row?.verb ?? "add-on command", target: row?.target ?? "add-on", undone: r.undone };
    });
    ctx.report("My saved revisions, labelled", labelled);
    const counts = new Map<string, number>();
    for (const r of labelled) counts.set(r.verb, (counts.get(r.verb) ?? 0) + 1);
    ctx.report("My saves by verb", [...counts].sort((a, b) => b[1] - a[1]).map(([verb, n]) => `${verb}: ${n}`));
  },
});
