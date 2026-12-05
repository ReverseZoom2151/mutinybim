import { generateAssetBasis, type Command } from "@permitzip/bim-kernel";

/** A paper inspection of what the shared generator knows and what it leaves unstated. */
export function showcaseAssetBasisPlate(): Command[] {
  const shape = (key: string, label: string, unit: "m" | "ft", span: number, bay: number, floor: number, rise: number) => generateAssetBasis({
    assetId: key, name: label, revision: "first-study", unit, datum: { mode: "local" },
    grid: { x: [{ id: "x0", label: "X0", at: 0 }, { id: "x1", label: "X1", at: span }], y: [{ id: "y0", label: "Y0", at: 0 }, { id: "y1", label: "Y1", at: bay }] },
    zones: [{ id: "main", label, x0: "x0", x1: "x1", y0: "y0", y1: "y1", floor: 0, top: floor * 2,
      reference: { state: "specified", basis: `sha256:${"3".repeat(64)}` } }],
    members: [{ id: "axis", label: "Graded line", a: { x: "x0", y: "y1", height: floor }, b: { x: "x1", y: "y1", height: floor + rise },
      reference: { state: "provisional", why: "Awaiting member profile" } }],
    sections: [{ id: "edge-cut", axis: "x", station: "x1" }],
  });
  const examples = [shape("propagation-hall", "Growing hall", "m", 12, 10, 3, -0.072), shape("transfer-depot", "Transfer depot", "ft", 52, 41, 11, 0.13)];
  // A non-storey drawing datum already used by Showcase avoids changing the project level order.
  const levelId = "L1_CLG", level = "L1 Ceiling", elevationMm = Math.round(9 * 304.8);
  const point = (x: number, y: number) => ({ x, y });
  const reference = { state: "specified", basis: `sha256:${"5".repeat(64)}` } as const;
  const ring = (...corners: readonly (readonly [string, string])[]) => corners.map(([x, y]) => ({ x, y }));
  const marks = (axis: string, values: readonly number[]) => values.map((at, i) => ({ id: `${axis}${i}`, label: `${axis.toUpperCase()}${i}`, at }));
  const proof = (assetId: string, unit: "m" | "ft", x: readonly number[], y: readonly number[], floorTop: number, thickness: number, underside: number) =>
    generateAssetBasis({
      assetId, name: "Synthetic envelope scope", revision: "layout-one", unit, datum: { mode: "local" },
      grid: { x: marks("x", x), y: marks("y", y) },
      zones: [{ id: "study", label: "Declared design extent", x0: "x0", x1: "x3", y0: "y0", y1: "y3", floor: floorTop, top: underside, reference }],
      members: [],
      envelopes: [
        { id: "deck", label: "Notched floor", surface: "floor", reference, top: floorTop, thickness,
          outline: ring(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y2"], ["x0", "y2"]) },
        { id: "canopy", label: "Single-plane triangular cover", surface: "shed_cover", reference, underside, thickness,
          outline: ring(["x0", "y0"], ["x3", "y0"], ["x3", "y2"]), grade: { axis: "x", toward: "positive", rise: 0.05 } },
      ],
      sections: [{ id: "main-cut", axis: "x", station: "x1" }],
    });
  // Keep the synthetic studies beyond the parcel modeled by the site photometrics.
  const shapes = [proof("g057-hall", "m", [0, 4, 8, 12], [25, 30, 35, 39], -5, 0.15, -2),
    proof("g057-depot", "ft", [54, 75, 96, 116], [82, 103, 121, 133], -16, 0.75, -7)];
  const bodies: Command[] = shapes.flatMap((asset) => asset.envelopes!.flatMap((row): Command[] => {
    const native = row.native;
    if (!native) return [];
    const common = { type: "create_element" as const, elementId: row.id, levelId, label: row.label,
      placement: { kind: "area" as const, outline: [...row.outlineMm] }, size: { thicknessMm: native.thicknessMm } };
    return native.kind === "floor" ? [{ ...common, kind: "slab", baseOffsetMm: native.topMm - elevationMm }] :
      [{ ...common, kind: "architecture.roof", values: { "architecture.base_offset_mm": native.undersideMm - elevationMm,
        "architecture.roof_form": "shed", "architecture.slope_direction_deg": 0, "architecture.slope_rise": native.plane!.rise } }];
  }));
  return [
    ...bodies,
    { type: "create_view", viewId: "view-g057-envelopes", name: "Native asset envelopes", viewType: "floor_plan",
      crop: { min: point(-1000, 24000), max: point(36500, 42500) }, props: { level, scale: 100, discipline: "architecture" } },
    { type: "create_sheet", sheetId: "sheet-g057-asset-basis", number: "G-057", name: "ASSET GENERATION BASIS",
      discipline: "general", group: "Coordination", sortOrder: 815 },
    { type: "place_viewport", viewportId: "viewport-g057-envelopes", sheetId: "sheet-g057-asset-basis",
      viewId: "view-g057-envelopes", center: point(365, 295) },
    { type: "create_text_note", itemId: "note-g057-asset-basis", ownerId: "sheet-g057-asset-basis", at: { x: 41, y: 58 }, width: 660,
      paragraphs: [
        { runs: [{ text: "SAME DESIGN-BASIS GENERATOR, TWO DIFFERENT ASSETS", bold: true }] },
        ...examples.map((r) => {
          const member = r.members[0]!, cut = r.sections[0]!.intersections[0]!.points[0]!;
          return { runs: [{ text: `${r.name} (${r.sourceUnit} source) · ${r.planBounds.max.x} × ${r.planBounds.max.y} mm. ${member.riseMm} mm rise over ${member.runMm} mm. Far section elevation ${cut.elevationMm} mm.` }] };
        }),
        { runs: [{ text: "Both axes remain reference-only because no member profiles were provided. A source receipt identifies the inputs, not an engineering approval." }] },
        { runs: [{ text: "Native notched slabs and sloped triangular covers are visible below. Open asset-generation for disjoint cuts, unsupported cover reasons and a floor revision." }] },
      ],
    },
  ];
}
