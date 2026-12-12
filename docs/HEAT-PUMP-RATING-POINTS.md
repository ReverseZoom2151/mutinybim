# Read an authored heat-pump rating curve

Use `mechanical.heatPumpHeatingPoint` on an exact saved water-to-water mechanical part. Its type stores the ratings as two shared performance curves in `curves` (the same kernel `PerformanceCurve` other add-ons use): `heating_capacity` in W and `heating_cop` (unit `1`). Each is a `table_lookup_nd` with the same four axes, in any order:

- `source_entering_temperature` (K): two to 32 rated source water temperatures, strictly increasing.
- `load_leaving_temperature` (K), `source_liquid_flow` (m3/s), `load_liquid_flow` (m3/s): one value each, the fixed rating basis.

A curve can be written inline on the type or saved once in the model's shared performance curves (`thermal.upsertCurve`) and named by key. The type also needs a text value `rating_source` naming the reviewed source (cut sheet or test report). The `heat-pump-rating-points` script reference shows a complete type.

The calculation returns the exact rating point, or a straight-line value between the two enclosing temperatures, for capacity and COP separately, and derives full-load equipment electric input as capacity divided by COP. The result names the source, saved part/type revision, where each curve came from, a digest of both curves and the source, the fixed conditions, and the bounding points. Missing or malformed curves, a different rated condition, cubic interpolation, and temperatures outside the rated points have no numeric answer. A single nominal COP will not be substituted. No flow or temperature is inferred from connected geometry.

Showcase M-304 plots the three synthetic authored points in separate capacity and COP charts. Use `documents.placeChart` with chart `mechanical.heat_pump_heating_points`, and params `partId` and `display` (`capacity` or `cop`), to print these same live curves. There is no automatically proposed model edit, EnergyPlus equipment conversion, equipment sizing, seasonal/defrost model, circuit sizing, or actual project rating. Real rating data and permit judgments still need discipline review.
