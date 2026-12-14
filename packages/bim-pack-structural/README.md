# @permitzip/bim-pack-structural

The MutinyBIM Structural pack (namespace `struct`). Apache-2.0, private, version 0.1.0.

## What it proves

That a whole discipline can be added to MutinyBIM as a pack, through the add-on
contract only, with **no kernel edits**. It imports `@permitzip/bim-pack`,
`@permitzip/bim-units`, zod and the kernel's published subpaths, nothing else
(`packages/bim-kernel/__tests__/c5k-proof-pack-isolation.test.ts`).

## What it contributes

- **Classes** with IFC 4.3 hints: steel beams (`IfcBeam` BEAM) and columns
  (`IfcColumn` COLUMN) placed along lines, pad footings (`IfcFooting`
  PAD_FOOTING) at points, roof and floor decks (`IfcSlab` ROOF / FLOOR) over
  areas with a span direction.
- **A wide-flange catalogue** (eight W-shapes, AISC Manual 16th Ed. Table 1-1,
  not yet checked against the printed table), Ix and Sx as typed quantities.
- **Parameters** (section, steel grade, live load use) on the parameter-set
  point, so the Inspector, schedules, agent tools and IFC export offer them.
- **Live load by use**: a `struct.live_load` space-use rate (psf over area),
  its value on the built-in office, corridor, retail and storage uses, and a
  roof use; ASCE 7-22 Table 4.3-1, unreduced.
- **Tributary areas** as a derived-zone rule (`struct.tributary`) with a
  dependency signature, and a `struct.tributary` zone purpose.
- **The gravity load path**: a `struct.gravity_load` service row and a
  network-to-total adapter (`struct.load_path`); the kernel walks and totals
  reactions down deck → beam → column → footing (`serviceNetworkTotals`), by
  load case (dead, live, equipment). Beams expose separate live-load and
  combined service-load elastic deflections and calculated span-to-deflection
  ratios when explicit E and catalogue strong-axis Ix are available.
- **A lint rule** (`struct.footing_unsupported`) and **a calc**
  (`struct.simple_beam`: reactions, largest moment, utilisation and, given
  E and I, the largest elastic deflection and where it is).
- **Lateral and footing calcs**, run with `ctx.calc` and needing no model:
  `struct.asce7_seismic_base_shear` (ASCE 7-22 §12.8 equivalent lateral
  force), `struct.asce7_wind_mwfrs_directional` (ASCE 7-22 Ch. 27 velocity
  and design pressures), `struct.diaphragm_shear`,
  `struct.shear_wall_unit_shear` (unit shear and hold-downs),
  `struct.geo_bearing_capacity_general`, `struct.geo_consolidation_settlement`
  and `struct.geo_immediate_settlement`. Site values and every coefficient
  from a code table, map or soil report are inputs given with their source
  (`{ value, source }`): none are built in. A value that can't be worked out
  without an optional input is null with a "Not checked" warning. Each run
  says it needs licensed review.

## Limits

- One service-level load case. No load factors or combinations (scenarios,
  round 6), no live-load reduction. The lateral calcs above take the forces
  you give them; the model's load path carries gravity loads only.
- Deflection only when both E and I are given (never a default): elastic
  bending, constant EI, small deflections, no shear deformation, positive
  down. Live deflection uses the modeled live load only; total deflection uses
  dead + live + equipment. Ratios are calculated L/Δ values, not code limits.
  Missing stiffness omits deflection values. A beam carrying no live-loaded deck
  reports zero live deflection; a beam carrying a deck with missing or unknown
  occupancy omits live deflection and reports incomplete live loading rather
  than reporting zero. No deflection limit is checked.
- One-way rectangular decks; beams square to the span; simple spans only.
- Footing and deck self-weight are not counted.
- Beam ends are network nodes of their own (`<beamId>@start`), because one
  edge factor can't split a beam's loads case by case. Open gaps are listed in
  the internal design note, "Foundation gaps found".
