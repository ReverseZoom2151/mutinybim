/** @jest-environment node */
import { buildViewScene, modelToPaper, tagLines, type TagSpec } from "../src";
import { COPPER, CW, FT, IN, K15Model, SA, WC } from "./k15-fixtures";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });

it("prints live size tags on section elbows beside a run and a marked part", () => {
  const model = new K15Model();
  model.place("fixture", WC, 3 * FT, FT, 0, "WC-4");
  model.ok({ type: "route_run", idPrefix: "water", levelId: "lvl-1", domain: "pipe", system: CW, elevationMm: 5 * FT, size: COPPER(2), points: [pt(1, 1), pt(8, 1), pt(8, 6)] });
  model.ok({ type: "route_run", idPrefix: "air", levelId: "lvl-1", domain: "duct", system: SA, elevationMm: 9 * FT, size: { shape: "round", diameter: 10 * IN }, points: [pt(1, 1), pt(14, 1), pt(14, 6)] });
  model.ok({ type: "create_view", viewId: "sec", name: "Service section", viewType: "section", crop: { min: pt(0, -1), max: pt(20, 14) },
    props: { scale: 24, section: { start: pt(0, 0), end: pt(20, 0), direction: 1, depthMm: 7 * FT } } });
  const water = model.fits("water")[0]!;
  const air = model.fits("air")[0]!;
  const tag = (elementId: string, template: TagSpec["template"], x: number, y: number) =>
    model.ok({ type: "add_drawing_item", itemId: "tag-" + elementId, ownerId: "sec", shape: "tag", points: [pt(x, y)], tag: { elementId, template, leader: true } });
  tag(water.id, "pipe_size", 11, 6);
  tag(air.id, "duct_size", 17, 11);
  tag("fixture", "fixture", 6, 2);
  tag("water-s1", "pipe_size", 4, 7);
  const { scene, frame } = buildViewScene(model.head, "sec");
  const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
  for (const point of [pt(8, 5), pt(14, 9)]) {
    const tip = modelToPaper(frame, point);
    expect(scene.primitives.some((p) => p.kind === "line" && p.pen === "thin" && Math.hypot(p.b.x - tip.x, p.b.y - tip.y) < 0.01)).toBe(true);
  }
  expect(labels.filter((s) => s === '2" copper')).toHaveLength(2);
  expect(labels).toContain('10"Ø');
  expect(labels).toContain("WC-4");
  expect(tagLines(model.head, { elementId: water.id, template: "auto", leader: true })).toEqual(['2" copper']);
});
