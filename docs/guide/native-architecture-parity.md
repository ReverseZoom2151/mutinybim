# Check native authoring parity

The local parity fixture starts with one synthetic level at revision 0. It
compares editor input commands, an isolated kit runner with the same server
feature set, and actual core MCP check, preview and apply. It uses no model
provider, benchmark holdout, or scored agent runs.

    npx jest --runInBand --runTestsByPath tools/mutinybench/__tests__/native-architecture-parity.test.ts

A wall drawn 16 feet long and a 36-inch door centred six feet from its start
must produce the expected native IDs, dimensions, host and mark. The resulting
IFC is byte-identical with fixed project metadata and timestamp. The report
checks independently that opening void and fill relations exist, that preview
does not save and that the accepted change advances exactly one revision.

An overwide door must be refused without an edit. The editor must withhold the
command and indicate fit failure. The runner and MCP must both return the
kernel refusal and host ID. Additional controls cover the exact fractional
station at either wall end. Editor mouse input can clamp to a valid station;
the script's explicit distance is not silently moved.

## Constrained part

The editor builds a starter box in place, then edits its type in the
inspector. The kit builds a separate parametric box and changes the same
dimension. At 36 inches and again at 4.5 feet the three exports must agree
byte for byte. The STEP checks also require type and storey relationships,
placement at (1828.8, 3048, 0) mm, and a closed twelve-triangle body with
eight expected corners. Width and height stay at 24 inches.

## Linked wall

Run the read-only `linked-wall-station` example with the synthetic wall in
the test to reproduce the five probe points on Showcase sheet A-103.
An unlinked model reports no nearby wall. The editor uses the indexed
reference candidates. Check that the station stays at 1828.8 mm and the
outward direction stays the same just inside, on and outside the 203.2 mm
face. The opposite face reverses direction. The final point is out of reach.

## Pipe connection

A copper branch ending 30 mm short of the main can connect squarely with
one hosted fitting. All three paths produce the same IFC. With a 45-degree
branch, all three return `unsupported_geometry` and identify the same
elements. The refused preview offers no apply operation.

These synthetic cases exercise actual editor intent and command logic.
They do not establish browser picking accuracy, general IFC equivalence
or compatibility with another authoring engine.
