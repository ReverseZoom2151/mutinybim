# Roof installation interface

`building.roofInterface` prepares a read-only structural handoff for one saved roof. Declare the native roof and its level in reads, along with any selected equipment, equipment types and source underlays. The position and areas are in the model's plan, not actual sloped surface lengths and areas.

The roof footprint excludes modeled openings read by the script. Supply the hosted opening reads explicitly where present. Supply access and clearance reservations as plan rectangles. Overlapping rectangles count once, and only the part on the roof is reserved. The remaining plan area is relative to that supplied scope. It is not a code-compliant usable area or a model-wide access assessment. When there are no supplied reservations, the report does not infer a usable area.

A native placed-equipment footprint comes from its part bounding geometry, including its plan rotation. For an array, provide a simple convex projection and a saved source pin. The report distinguishes its footprint from the independently declared module area. It points out named reservations and roof openings the projection overlaps.

Record source-pinned mass and/or specified weight with its named condition. The report does not infer one from the other, compute loads, size anything or assess roof capacity. No model or project source is changed.

Run `npm run example -- roof-interface --showcase` to see the worked example on a saved roof with deliberately missing supplier information.
