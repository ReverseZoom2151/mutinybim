// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

const q = (kind: string, value: number) => ({ kind, value });
const points = [[273.15, 10_000, 2.4], [283.15, 14_000, 3.2], [293.15, 18_000, 4]].map(([k, w, cop]) => ({
  sourceEnteringTemperature: q("temperature", k!), heatingCapacity: q("thermal_power", w!), cop: q("ratio", cop!),
}));
const curve = JSON.stringify({ model: "water-to-water-full-load-heating-v1", sourceRef: "synthetic-hp-test-r1",
  conditions: { sourceLiquidFlow: q("flow_liquid", 0.0007), loadLiquidFlow: q("flow_liquid", 0.0009), loadLeavingTemperature: q("temperature", 308.15) }, points });

const type: PartTypeDefinition = {
  familyName: "Synthetic water-to-water heat pump", typeName: "Heating rating test", category: "mechanical_equipment",
  typeParams: [{ name: "heat_pump_heating_points", kind: "text", label: "Authored heating rating points", maxLength: 10_000 }],
  typeValues: { heat_pump_heating_points: curve }, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 450], size: [800, 700, 900] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [800, 700] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "synthetic-rating-v1" },
};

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
        { runs: [{ text: "The solid lines join three authored full-load heating points on HP-T1. Source water flow 0.70 L/s, load water flow 0.90 L/s, load leaving water at 35 °C." }] },
        { runs: [{ text: "No extrapolation, seasonal performance, equipment sizing, or defrost assessment. Synthetic data only." }] },
      ] },
    figure("capacity", 20), figure("cop", 220),
  ];
}
