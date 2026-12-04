# Generate native building candidates from a design basis

Use `building.previewAssetBasis(basis)` for exact authored grid stations, zones, member axes, and optional floor and cover outlines. `building.placeAssetBasis` stages physical candidates only for the exact reviewed digest. It does not update an existing authored model. The same calls work on the metric growing hall and the foot-source transfer depot in `bim_script_reference({ example: "asset-generation" })`. Showcase G-057 shows two native specimens in one plan view, built from the same basis format.

Each entry in the optional `envelopes` list names a stable `id`, a label, and an ordered `outline` of grid station pairs such as `{ "x": "x2", "y": "y1" }`. The final edge joins back to the first point. Do not list the closing point again. Give each envelope a `reference` with its exact specified basis digest or a provisional reason. The digest identifies a supplied design basis. It is not a signature, approval, capacity calculation, or manufacturer selection.

| Surface | Required geometry | Result |
| --- | --- | --- |
| `floor` | `top` and vertical `thickness` in the basis unit | Native slab. The explicitly authored simple concave outline is retained, including a notch or open courtyard. |
| `flat_cover` | `underside` and vertical `thickness` | Native flat roof on a convex outline. |
| `shed_cover` | `underside` at the low edge, vertical `thickness`, and `grade: { axis, toward, rise }` | Native single-plane roof on a convex outline. Rise is a positive, unitless rise per run along `x` or `y`, toward increasing or decreasing coordinates. |
| `multi_plane_cover` | An explicit outline and `why` for leaving it unmodeled | Reference only. No fallback roof. |

In all cases heights refer to model zero, not the selected level's origin. The native floor and roof edits use an offset to place those elevations from the selected level. The ordinary model preview and apply approval still apply. The Architecture pack must be enabled to place roofs. A registered survey transform is checked separately and is not silently reapplied to model-local geometry.

Non-simple, repeated, or unknown grid corners are rejected. Provisional inputs and concave or multi-plane covers stay reference-only. The ordinary single-plane roof would take a convex hull and fill a notch. For a known multi-panel layout, describe and verify the individual convex panels instead. This feature does not infer holes, curved edges, wall systems, glazing, joints, roof valleys, loads or engineering details. It also does not change IFC export.

Preview sections show exact grid-plane intersections as separate intervals. Each modeled span has endpoint top and bottom millimetre values, while unmodeled spans have no heights. A cut through two wings does not invent a bridge. `building.compareAssetBases` reports changed versus unchanged stable object IDs, including affected sections. To preserve existing authored work, the kit creates fresh candidates in a new model or revision study. It does not replace existing objects. A replay of the same stable identifiers does not claim that existing objects are available to overwrite.
