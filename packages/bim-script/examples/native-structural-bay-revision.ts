/**
 * Native feasibility study on a disposable model (or disposable Showcase).
 * The supplied member sizes are placeholders, not engineering selections.
 * Run once at 6 m, approve, then rerun with reviewedSpan = 6 and span = 7.2
 * (MCP length values are SI metres). Inspect S-990 before approving again.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const PREFIX = "str-bay-study";
const BASE_X = 100_000;
const BASE_Y = -30_000;
const HEIGHT = 4_200;
const SECTION = "W14x22";
const SHEET = PREFIX + "-sheet";
const FOUNDATION = PREFIX + "-foundation";
const FRAMING = PREFIX + "-framing";
const SECTION_VIEW = PREFIX + "-section";
const UPPER = PREFIX + "-level";
const toPlan = (p: { x: number; y: number }) => ({ x: units.mm(p.x), y: units.mm(p.y) });
const pt = (x: number, y: number) => ({ x, y });
type Point = ReturnType<typeof pt>;
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function bay(label: string, originX: number, width: number, depth: number) {
  const corners = [pt(originX, BASE_Y), pt(originX + width, BASE_Y), pt(originX + width, BASE_Y + depth), pt(originX, BASE_Y + depth)];
  const id = (kind: string, i: number) => `${PREFIX}-${label}-${kind}${i + 1}`;
  return {
    label,
    dimension: `${PREFIX}-${label}-span`,
    width,
    depth,
    corners: corners.map((at, i) => ({ at, footing: id("f", i), column: id("c", i) })),
    beams: corners.map((from, i) => ({ from, to: corners[(i + 1) % 4]!, id: id("b", i) })),
  };
}
const bays = (spanMm: number) => [bay("a", BASE_X, spanMm, 4_500), bay("b", BASE_X + 13_500, 5_200, 6_600)];
const elementsOf = (item: ReturnType<typeof bay>) => [...item.corners.flatMap((c) => [c.footing, c.column]), ...item.beams.map((b) => b.id)];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "column", "component", "view", "sheet", "drawing_item", "viewport"] },
  parameters: {
    reviewedSpan: { type: "quantity", kind: "length", unit: "m", label: "Bay A span at the reviewed revision", min: units.m(4), max: units.m(8), default: units.m(6) },
    span: { type: "quantity", kind: "length", unit: "m", label: "Proposed Bay A span", min: units.m(4), max: units.m(8), default: units.m(6) },
  },
  run(ctx, { reviewedSpan, span }) {
    const asMm = (value: typeof span) => Math.round(units.in_(value, "mm"));
    const previous = bays(asMm(reviewedSpan));
    const proposed = bays(asMm(span));
    const ids = [...previous.flatMap(elementsOf), ...previous.map((b) => b.dimension), FRAMING, FOUNDATION, SECTION_VIEW, SHEET, UPPER];
    const present = ids.filter((id) => ctx.model.find(id));
    const changing = present.length > 0;
    const verifyReviewed = (condition: boolean, id: string) => {
      if (!condition) throw new Error(`The saved bay study no longer matches the reviewed layout at ${id}. Reopen S-990 before proposing another span.`);
    };
    const viewports = ctx.model.ofKind("viewport").filter((el) => el.kind === "viewport" && el.sheetId === SHEET);

    if (!changing) {
      if (ctx.model.ofKind("sheet").some((el) => el.kind === "sheet" && el.number === "S-990"))
        throw new Error("This study uses S-990 and the number is already taken. Run on a disposable model without that sheet.");
      const base = ctx.model.levels().find((el) => el.kind === "level" && el.name === "Level 1");
      const baseId = base?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const elevation = base?.kind === "level" ? base.elevationMm : 0;
      const topId = building.level(ctx, { id: UPPER, name: "Structural study top", elevation: units.mm(elevation + HEIGHT) });
      for (const b of proposed) {
        b.corners.forEach(({ at, footing, column }, i) => {
          building.footing(ctx, { id: footing, level: baseId, at: toPlan(at), width: units.mm(1_200), depth: units.mm(1_000), thickness: units.mm(350),
            baseOffset: units.mm(-150), mark: `Study ${b.label.toUpperCase()} F${i + 1}` });
          building.column(ctx, { id: column, level: baseId, topLevel: topId, at: toPlan(at), section: SECTION,
            mark: `Study ${b.label.toUpperCase()} C${i + 1}` });
        });
        b.beams.forEach(({ from, to, id }, i) => {
          building.beam(ctx, { id, level: topId, from: toPlan(from), to: toPlan(to), section: SECTION,
            mark: `Study ${b.label.toUpperCase()} B${i + 1}` });
        });
      }
      const crop = { from: toPlan(pt(BASE_X - 1_800, BASE_Y - 1_500)), to: toPlan(pt(BASE_X + 20_600, BASE_Y + 8_100)) };
      documents.planView(ctx, { level: baseId, name: "Bay study foundation plan", id: FOUNDATION, discipline: "structure",
        scale: 64, viewBottom: units.mm(-900), crop });
      documents.planView(ctx, { level: topId, name: "Bay study framing plan", id: FRAMING, discipline: "structure",
        scale: 64, viewBottom: units.mm(-900), crop });
      documents.sectionView(ctx, { name: "Bay study framing section", id: SECTION_VIEW, discipline: "structure", scale: 64,
        from: toPlan(pt(BASE_X - 1_500, BASE_Y)), to: toPlan(pt(BASE_X + 20_100, BASE_Y)), depth: units.mm(1_000),
        crop: { from: toPlan(pt(0, elevation - 1_200)), to: toPlan(pt(21_600, elevation + 6_200)) },
        referencingView: FOUNDATION, showInDisciplines: ["structure"] });
      documents.sheet(ctx, { number: "S-990", name: "SYNTHETIC STRUCTURAL BAY STUDY", discipline: "structure", id: SHEET });
      const locations = [{ id: FOUNDATION, at: pt(220, 150) }, { id: FRAMING, at: pt(595, 150) }, { id: SECTION_VIEW, at: pt(220, 405) }];
      for (const { id, at } of locations) ctx.edit({ type: "place_viewport", viewportId: id + "-vp", sheetId: SHEET, viewId: id, center: at });
      for (const b of proposed) {
        const witness = b.beams[0]!;
        documents.dimension(ctx, { id: b.dimension, view: FRAMING, from: toPlan(witness.from), to: toPlan(witness.to), offset: units.mm(-12),
          refs: [{ elementId: witness.id, anchor: "start" }, { elementId: witness.id, anchor: "end" }] });
      }
    } else {
      for (const id of ids) verifyReviewed(present.includes(id), id);
      for (const id of [FRAMING, FOUNDATION, SECTION_VIEW]) {
        verifyReviewed(ctx.model.find(id)?.kind === "view" && viewports.some((el) => el.kind === "viewport" && el.id === id + "-vp" && el.viewId === id), id);
      }
      const sheet = ctx.model.find(SHEET);
      verifyReviewed(sheet?.kind === "sheet" && sheet.number === "S-990", SHEET);
      for (const b of previous) {
        for (const corner of b.corners) {
          for (const [id, kind, expectedClass] of [[corner.footing, "component", "struct.footing_pad"], [corner.column, "column", "struct.column_steel"]] as const) {
            const el = ctx.model.get(id);
            verifyReviewed((el.kind === "column" || el.kind === "component") && el.kind === kind && el.classId === expectedClass &&
              el.placement?.kind === "point" && same(el.placement.position, corner.at), id);
          }
        }
        for (const member of b.beams) {
          const el = ctx.model.get(member.id);
          verifyReviewed(el.kind === "beam" && el.classId === "struct.beam_steel" && el.placement?.kind === "line" &&
            same(el.placement.start, member.from) && same(el.placement.end, member.to), member.id);
        }
        const dimension = ctx.model.get(b.dimension);
        verifyReviewed(dimension.kind === "drawing_item" && dimension.ownerId === FRAMING && dimension.shape === "dimension" &&
          dimension.dim?.refs?.length === 2 && dimension.dim.refs[0]?.elementId === b.beams[0]?.id && dimension.dim.refs[0]?.anchor === "start" &&
          dimension.dim.refs[1]?.elementId === b.beams[0]?.id && dimension.dim.refs[1]?.anchor === "end", b.dimension);
      }
      const from = previous[0]!;
      const to = proposed[0]!;
      if (from.width !== to.width) {
        to.corners.forEach((corner, i) => {
          if (same(from.corners[i]!.at, corner.at)) return;
          for (const id of [corner.footing, corner.column]) {
            const el = ctx.model.get(id);
            if ((el.kind !== "column" && el.kind !== "component") || el.placement?.kind !== "point") throw new Error(`Point placement changed at ${id}.`);
            ctx.edit({ type: "set_element_placement", elementId: id, placement: { ...el.placement, position: corner.at } });
          }
        });
        to.beams.forEach((next, i) => {
          const old = from.beams[i]!;
          if (same(old.from, next.from) && same(old.to, next.to)) return;
          const el = ctx.model.get(next.id);
          if (el.kind !== "beam" || el.placement?.kind !== "line") throw new Error(`Line placement changed at ${next.id}.`);
          ctx.edit({ type: "set_element_placement", elementId: el.id, placement: { ...el.placement, start: next.from, end: next.to } });
        });
      }
    }

    ctx.label(changing ? "Review a span revision on the synthetic structural bay" : "Build two synthetic native structural bays");
    ctx.note({ publicNote: "Synthetic geometry study only. Member sizes are input placeholders, not sizing or as-built verification." });
    ctx.report("Native structural bay study", {
      basis: "Synthetic geometry only. No sizing, code checks or as-built claim.",
      baseRevision: ctx.model.revision,
      sheet: SHEET,
      views: [FOUNDATION, FRAMING, SECTION_VIEW],
      bays: proposed.map((b) => ({ name: b.label, widthMm: b.width, depthMm: b.depth, elementIds: elementsOf(b), dimensionId: b.dimension })),
    });
  },
});
