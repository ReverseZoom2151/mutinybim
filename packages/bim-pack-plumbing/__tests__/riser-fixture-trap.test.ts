import { diagramNodes, evaluateDiagram, type DiagramHints } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { attach, partType, SAN } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";
import { hasMergedDwvRoots, plumbingDiagramGraph } from "../src";

function fixtureDrop(combined: boolean) {
  const b = new Building();
  const size = { shape: "pipe", nominalMm: 50.8, material: "pvc" } as const;
  b.ok({ type: "route_run", idPrefix: "tail", levelId: "lvl-1", domain: "pipe", size, elevationMm: 500, system: SAN,
    points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: -200 }, { x: 1800, y: 0, elevationMm: -200 }] });
  attach(b, "tail-s1", "start", "sink", "t-sink", partType("Floor sink", "plumbing_fixture", [
    { id: "c", kind: "sanitary", flow: 2, dir: [0, 0, -1] },
  ]), "FS-1");
  if (combined) b.ok({ type: "route_run", idPrefix: "other", levelId: "lvl-1", domain: "pipe", size, elevationMm: -500,
    system: { id: "sys-san-2", kind: "sanitary", name: "Second drain" }, points: [{ x: 0, y: 2000 }, { x: 1700, y: 2000 }] });
  const hints: DiagramHints = { detail: "schematic", pipeLabels: ["size"], showLoads: false, systemKinds: ["sanitary"] };
  b.ok({ type: "create_view", viewId: "riser", name: "Drainage", viewType: "detail", props: { diagram: { kind: "plumbing_riser", hints } } });
  const elbow = b.head.elements["tail-s1"];
  if (elbow?.kind !== "run_segment" || !elbow.links.end) throw new Error("Missing fixture turn");
  const fittingId = elbow.links.end.elementId;
  const labels = () => {
    const view = b.head.elements.riser;
    if (view?.kind !== "view") throw new Error("Missing riser");
    const ev = evaluateDiagram(b.head.elements, view, "imperial");
    return (ev?.items ?? []).flatMap(i => i.shape === "text" ? (i.note?.paragraphs ?? []).map(p => p.runs.map(r => r.text).join("")) : []);
  };
  return { b, fittingId, labels, hints };
}

it.each([false, true])("labels a two-port fixture trap once on a schematic riser (combined %s)", combined => {
  const { b, fittingId, labels, hints } = fixtureDrop(combined);
  expect(labels()).toContain("FS-1");
  expect(labels()).not.toContain("P-TRAP");
  b.ok({ type: "swap_fitting", fittingId, family: "dwv.fixture_p_trap" });
  expect(labels().filter(s => s === "P-TRAP")).toHaveLength(1);
  const graph = plumbingDiagramGraph(b.head.elements, hints);
  expect(hasMergedDwvRoots(graph.roots)).toBe(combined);
  expect(diagramNodes(graph).filter(n => n.elementId === fittingId && n.role === "device")).toHaveLength(1);
  b.ok({ type: "set_view_properties", viewId: "riser", props: { diagram: { kind: "plumbing_riser", hints: { ...hints, hidden: [fittingId] } } } });
  expect(labels()).not.toContain("P-TRAP");
  expect(labels()).toContain("FS-1");
});
