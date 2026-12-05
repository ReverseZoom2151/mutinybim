# Foundation and anchor references

`building.foundationHandoff` is a saved-model report, not a foundation design. It uses the structural pack's native pad placement reader to list selected pad IDs, levels, and local position at the top of the pad. It does not expose or propose dimensions. It will not turn an imported plan or reaction schedule into a footing.

Run the report against a saved revision without proposing edits. Declare the pad, source underlay and site IDs plus levels in the script's reads. Pass `expected: { modelId, revision }` when repeating an already prepared handoff. A different saved revision refuses the run. The report always includes the precise model and revision it read.

- Anchors each identify a native pad, a saved reference level, a local XY position and a signed offset from that level. They are references, not generated hardware. An ordered reference line reports signed rise divided by plan length, in percent. Missing anchors and zero plan run are reported instead of assigning a slope.
- Shared model positions are shown only with a saved site record, a named projected CRS and a named vertical datum. The report preserves local position independently. Coordinates are normalized to millimetres. Ground elevation records retain their station and declared vertical datum. A datum that differs from the saved model's is unresolved. The report does not apply any datum correction or turn ground evidence into founding criteria.
- Reaction rows keep the supplied pad, optional anchor, load case and named source axes. The report preserves the sign of the individual components, converting forces to N and moments to N·m. It makes no substitutions for absent components and does not rotate, combine or calculate reactions.
- Each supplied reference names a saved drawing underlay, an exact source SHA-256 digest and a page or row locator. The digest is compared to the digest already recorded in the model. The report does not reopen the source file, verify its contents or certify the design it depicts. Replaced, missing and unverified evidence does not satisfy a pad's evidence checks.

`npm run example -- foundation-anchor-handoff --showcase` reads two pads from Showcase and shows missing supplier references. The script tests exercise the same API with synthetic saved pad and underlay records.
