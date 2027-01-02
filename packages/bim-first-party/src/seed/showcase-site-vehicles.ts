// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type ParamValue, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { playBack } from "@permitzip/bim-pack-architecture";
import { RECORDED_CYCLE } from "./showcase-cycle.recorded";
import { RECORDED_VEHICLES } from "./showcase-site-vehicles.recorded";
import { motionComparisons } from "./showcase-motion";

const vehicles = { ...RECORDED_VEHICLES, ...RECORDED_CYCLE };
const cycleViewId = "view-g446-cycle";
const sheetId = "sheet-g446-site-vehicles";
const planId = "view-g446-site-vehicles-plan";
const yardId = "view-g446-site-vehicles-3d";
const printedId = "view-g446-site-vehicles-printed";
const groupId = "group-g446-site-vehicles";
const origin = { x: 60_000, y: 460_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** Parts from the site-vehicles and ride-a-cycle examples, recorded because this package runs no scripts. */
export function showcaseVehicleType(name: keyof typeof vehicles): PartTypeDefinition {
  const recorded = vehicles[name];
  const { familyName, typeName, instanceParams, behaviors, interactions } = recorded;
  return partDefinition(familyName, {
    typeName, category: "generic", instanceParams, ...(behaviors ? { behaviors } : {}), ...(interactions ? { interactions } : {}), typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "site-vehicles-1" },
    model: { schema: 3, id: `site_${name}`, types: [], ...playBack(recorded) },
  });
}

/** G-446: a bicycle, a scissor lift to drive or call, the mezzanine it reaches, a pickup to drive, a pallet jack to walk with and a dock leveler, in a yard away from the building and hidden everywhere but here. */
export function showcaseSiteVehiclesSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const floorId = "showcase-vehicle-floor";
  const placed = new Set<string>();
  const ids: string[] = [floorId];
  const place = (id: string, name: keyof typeof vehicles, x: number, y: number, mark: string, more: { readonly values?: Record<string, ParamValue>; readonly offsetMm?: number; readonly rotationDeg?: number } = {}): Command => {
    const partId = `showcase-vehicle-${id}`;
    const first = !placed.has(name);
    placed.add(name);
    ids.push(partId);
    return { type: "place_part", partId, typeId: `showcase-vehicle-${name}-type`, levelId: "L1", position: at(x, y), mark, ...more, ...(first ? { partType: showcaseVehicleType(name) } : {}) };
  };
  const sheetBox = { center: { ...at(8250, 5100), z: 3000 }, halfSize: { x: 7650, y: 5400, z: 3300 }, rotationDeg: 0 };
  // A view's box cuts whatever leaves it, so the one to drive in goes 4 m past the floor on every side, and higher than a lift all the way up.
  const walkBox = { center: { ...at(8000, 5000), z: 6000 }, halfSize: { x: 16_000, y: 14_000, z: 7000 }, rotationDeg: 0 };
  const link = { link: "yard lift" };
  const parts = [
    place("lift", "lift", 4000, 3000, "LIFT-1", { values: link }),
    place("lift-up", "lift", 8600, 3000, "LIFT-2", { values: { raise: 2600, extend: 900 } }),
    place("mezzanine", "mezzanine", 4000, 4700, "MEZZ-1"),
    place("call", "button", 700, 2600, "CALL-1", { values: link }),
    place("call-up", "button", 3100, 3750, "CALL-2", { values: link, offsetMm: 2900 }),
    place("dock", "dock", 11_000, 7600, "DOCK-1"),
    place("truck", "truck", 13_500, 4600, "PICKUP-1", { rotationDeg: -75 }),
    place("jack", "jack", 7100, 1200, "JACK-1"),
    place("pallet", "pallet", 5950, 1200, "LOAD-1"),
    place("cycle", "cycle", 2800, 9990, "BIKE-1"),
  ];
  return [
    { type: "create_group", groupId, name: "G-446 Site vehicles", description: "Synthetic yard; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-4000, -5000), at(20_000, -5000), at(20_000, 15_000), at(-4000, 15_000)] }, size: { thicknessMm: 150 } },
    ...parts,
    { type: "assign_elements_to_group", groupId, ids },
    {
      type: "create_3d_view", viewId: cycleViewId, name: "Cycle ride", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(2350, 8790), z: 1540 }, target: { ...at(2800, 9990), z: 650 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 64, orthoHeightMm: 5000 },
      cropBox: walkBox,
    },
    { type: "set_view_properties", viewId: cycleViewId, props: { ...show, visualStyle: "realistic", detailLevel: "fine" } },
    // One to walk in, with every bolt and tread, and line work for the sheet: at its scale they would be specks, and thousands of them.
    ...([[yardId, "Site vehicles, walk", "realistic", "fine", walkBox], [printedId, "Site vehicles", "hidden_line", "coarse", sheetBox]] as const).flatMap(([viewId, name, visualStyle, detailLevel, cropBox]): Command[] => [{
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(9800, -5200), z: 3800 }, target: { ...at(7000, 5000), z: 1500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 8000 },
      cropBox,
    }, { type: "set_view_properties", viewId, props: { ...show, visualStyle, detailLevel } }]),
    {
      type: "create_view", viewId: planId, name: "Site vehicles, plan", viewType: "floor_plan",
      crop: { min: at(-500, -200), max: at(15_900, 10_400) }, props: { ...show, level: "Level 1", scale: 192, detailLevel: "medium" },
    },
    { type: "create_sheet", sheetId, number: "G-446", name: "SITE VEHICLES TO DRIVE", discipline: "general", group: "Coordination", sortOrder: 8446, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g446-site-vehicles", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC YARD", bold: true }] },
        { runs: [{ text: "Open Cycle ride, start Walk, face BIKE-1 and press E. W cruises, Shift+W sprints, A and D steer, Space brakes, X holds a wheelie, F hops and E gets off. In the Site vehicles, walk view use E and W A S D on LIFT-1. R and F raise and lower it, T and G extend the deck. E steps onto MEZZ-1 when level, else onto the platform or ground. CALL-1 and CALL-2 send the lift up and down. R and F work the PICKUP-1 tailgate. On JACK-1 use W under LOAD-1, hold R to lift, S to tow and F to lower. The button by DOCK-1 works its leveler. Moving parts stop for people. Sizes are nominal. Walking leaves the model unchanged. See the site-vehicles and ride-a-cycle scripts." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g446-3d", sheetId, viewId: printedId, center: { x: 122, y: 118 }, scale: 90 },
    { type: "place_viewport", viewportId: "vp-g446-plan", sheetId, viewId: planId, center: { x: 276, y: 118 }, scale: 192 },
    ...motionComparisons(sheetId),
  ];
}
