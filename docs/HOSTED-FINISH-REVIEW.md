# Review an interior room-hosted finish

Use a complete saved model read. Name an exact drawn rectangular native space,
an uncut flat rectangular slab on the next uniquely identified building story,
and a saved ceiling type. Pick a four-corner horizontal rectangle strictly
inside both saved footprints. This mode refuses edge contact, conflicting
ceilings, slab openings or attached cutters, unknown layout, and stale pins.

Set the intended plane height above the lower level datum and the chosen
minimum datum height and gap below the named slab's underside. These are
project inputs, not default code requirements or a clearance from an
independently surveyed finished floor. The slab is a geometric reference,
not a designed suspension connection. Select the finish-only assumption.

Call `building.reviewHostedFinish` without a confirmation to read the exact
plan area, underside elevation, and gap. Submit the reviewed digest to
propose just the one native space-hosted cloud ceiling. Then approve through
the ordinary script preview. No host, slab, opening, load or support is
added or changed. See the worked `hosted-finish` script.

The worked example shows the patch on the lower reflected ceiling plan.
The upper plan and section are overhead-slab references. The current native
section renderer does not draw the finish plane.
