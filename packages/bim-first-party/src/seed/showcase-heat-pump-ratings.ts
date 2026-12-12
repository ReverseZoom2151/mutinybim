// SPDX-License-Identifier: Apache-2.0
import type { Command, LookupPerformanceCurveND, PartTypeDefinition } from "@permitzip/bim-kernel";

// One fixed rating basis (0.7 L/s source, 0.9 L/s load, 35 °C load leaving) in canonical SI.
const axes: LookupPerformanceCurveND["axes"] = [
  { variable: "source_entering_temperature", unit: "K", values: [273.15, 283.15, 293.15] },
  { variable: "load_leaving_temperature", unit: "K", values: [308.15] },
  { variable: "source_liquid_flow", unit: "m3/s", values: [0.0007] },
  { variable: "load_liquid_flow", unit: "m3/s", values: [0.0009] },
];

const type: PartTypeDefinition = {
  familyName: "Synthetic water-to-water heat pump", typeName: "Heating rating test", category: "mechanical_equipment",
  typeParams: [{ name: "rating_source", kind: "text", label: "Rating source" }],
  typeValues: { rating_source: "synthetic-hp-test-r1" },
  curves: {
    heating_capacity: { kind: "table_lookup_nd", axes, dependentVar: "heating_capacity", dependentUnit: "W", values: [10_000, 14_000, 18_000] },
    heating_cop: { kind: "table_lookup_nd", axes, dependentVar: "cop", dependentUnit: "1", values: [2.4, 3.2, 4] },
  },
  instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 450], size: [800, 700, 900] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [800, 700] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "synthetic-rating-v1" },
};

/** M-304: live capacity and COP charts read from one synthetic heat pump type's shared performance curves. */
export function showcaseHeatPumpRatingPoints(): readonly Command[] {
  const partId = "m27-heat-pump", sheetId = "sheet-m304-heat-pump-rating-points";
  const figure = (display: "capacity" | "cop", x: number): Command => ({ type: "add_drawing_item", itemId: `m304-hp-${display}`,
    ownerId: sheetId, shape: "figure", points: [{ x, y: 62 }, { x: x + 172, y: 179 }],
    figure: { kind: "chart", chart: "mechanical.heat_pump_heating_points", params: { partId, display } } });
  return [
    { type: "place_part", partId, typeId: "type-m27-heat-pump", partType: type, levelId: "L1", position: { x: -3500, y: -4500 }, mark: "HP-T1" },
    { type: "create_sheet", sheetId, number: "M-304", name: "HEAT PUMP RATING POINTS", discipline: "mechanical", group: "Mechanical", sortOrder: 406, titleBlock: "ansi_b_mutinybim" },
    { type: "create_text_note", itemId: "m304-rating-basis", ownerId: sheetId, at: { x: 20, y: 20 }, width: 380, textSize: 3,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC HEAT PUMP RATING POINTS", bold: true }] },
        { runs: [{ text: "The solid lines join three authored full-load heating points stored as shared performance curves on HP-T1. Source water flow 0.70 L/s, load water flow 0.90 L/s, load leaving water at 35 °C." }] },
        { runs: [{ text: "No extrapolation, seasonal performance, equipment sizing, or defrost assessment. Synthetic data only." }] },
      ] },
    figure("capacity", 20), figure("cop", 220),
  ];
}
