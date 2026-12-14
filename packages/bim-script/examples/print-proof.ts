// SPDX-License-Identifier: Apache-2.0
/**
 * Print Proof: put a plan on a sheet, then check the printed sheet against the model.
 * A storage room drawn in the middle of an office prints its name and number on top of the
 * office's, so the proof reports two collisions. Nothing is changed to fix it: the report says where.
 * The proof also gives the sheet's print hash: keep it with the issued page to tell later which pages changed.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const square = (x: number, y: number, w: number) => [
  { x: units.ft(x), y: units.ft(y) }, { x: units.ft(x + w), y: units.ft(y) },
  { x: units.ft(x + w), y: units.ft(y + w) }, { x: units.ft(x), y: units.ft(y + w) },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Print a plan on a sheet and proof it against the model");
    ctx.note({ publicNote: "Two rooms' labels print on the same spot; Print Proof names them and where they land on the paper." });
    const level = building.level(ctx, { name: "Proof Level", elevation: units.ft(0) });
    building.space(ctx, { level, number: "101", name: "Office", outline: square(2, 2, 12) });
    building.space(ctx, { level, number: "102", name: "Storage", outline: square(6, 6, 4) });
    const plan = documents.planView(ctx, { level, name: "Proof Level - Plan", scale: 48 });
    const sheet = documents.sheet(ctx, { number: "A-901", name: "PRINT PROOF SAMPLE", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(250) });
    const proof = documents.proofSheet(ctx, sheet, { labelsOnly: true });
    ctx.report(`Sheet ${proof.sheetNumber}: ${proof.counts.collision} label collision(s)`, proof);
    // A scene comparison cannot verify host-supplied image bytes or the finished PDF.
    const first = documents.pageRevisionSet([], [proof]);
    ctx.report("Page register", first);
    ctx.report("Recheck", documents.pageRevisionSet(first.latest, [documents.proofSheet(ctx, sheet)]));
    ctx.report(`Sheet ${proof.sheetNumber} print hash`, proof.printHash);
  },
});
