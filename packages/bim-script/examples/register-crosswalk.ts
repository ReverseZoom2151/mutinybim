/**
 * Join the model's door register to a second reading of the same sheet by door mark, and list what agrees,
 * what differs cell by cell, and what only one register has. The second reading here is made up from the
 * first, with one difference of each kind planted. Run on an empty model, or set `showcase` to true for
 * A-103's Door Schedule. Reads only; nothing in the model changes.
 */
import { building, checks, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "view", "wall", "element_type"] },
  parameters: { showcase: { type: "boolean", label: "Use the Showcase Door Schedule", default: false } },
  run(ctx, { showcase }) {
    let schedule = "Door Schedule";
    if (!showcase) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const walls = building.walls(ctx, { level, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(30), y: units.ft(0) }],
        thickness: units.in(6), height: units.ft(9) });
      for (const [i, mark] of ["X101", "X102", "X103"].entries())
        building.door(ctx, { wall: walls.element(1), along: units.ft(5 + i * 9), width: units.in(36), mark, handing: "LHR" });
      schedule = documents.schedule(ctx, { name: "Door Schedule", classes: ["arch.door"], columns: ["mark",
        { id: "handing", kind: "field", path: "architecture.door_handing", heading: "HANDING" }], sort: ["mark"] });
    }
    const model = documents.scheduleRows(ctx, schedule).rows.map((row) => ({ mark: row.cells.mark ?? null, handing: row.cells.handing ?? null }));
    if (model.length < 3) throw new Error(`${schedule} has ${model.length} doors; the crosswalk needs 3 to plant one difference of each kind.`);
    // The second reading: the first door read the same, the second with its hand read the other way, the third missed,
    // and a door the model doesn't have.
    const flip = (h: unknown) => (h === "LHR" ? "RHR" : "LHR");
    const sheet = [model[0]!, { ...model[1]!, handing: flip(model[1]!.handing) }, { mark: "X999", handing: "RH" }];
    const r = checks.compareRegisters(ctx, { a: { name: "model", rows: model.slice(0, 3) }, b: { name: "second reading", rows: sheet }, key: "mark" });
    if (r.agree.length !== 1 || r.differ.length !== 1 || r.onlyA.length !== 1 || r.onlyB.length !== 1) throw new Error(`Unexpected crosswalk: ${r.summary}`);
    ctx.label("Door register crosswalk: model against a second reading");
    ctx.report("Door register crosswalk", { summary: r.summary, differences: r.differences, onlyInModel: r.onlyA, onlyInSecondReading: r.onlyB });
  },
});
