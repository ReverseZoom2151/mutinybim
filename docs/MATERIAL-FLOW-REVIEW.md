# Review where materials move

Use `building.materialFlow` to record the intended flow between receiving, storage, processing and dispatch. Name each stage and its native room or space. Draw the intended route as points in the model's plan, and name the placed parts expected at each stage. If a part depends on a routed or logical service connection, include the connector and matching record ID.

The report confirms whether each path endpoint lies in its named footprint, whether two stages share an outline segment, and whether a rotation-aware part plan box fits within one of the stage's room outlines. Shared geometry does not establish a doorway, and the length is for the declared path only. This is not a clearance, traffic, capacity, service-sizing or process-engineering check.

Keep the `footprints` receipt after the first saved-model read. Give it to the same layout as `previous` after changes are saved. The report compares room and equipment geometry at both revisions and flags any affected routes and equipment. A changed graph, foreign or non-earlier receipt cannot be compared. A supplied receipt records prior observations and does not attest historical server permissions or authenticity. Changing the graph intentionally starts a new baseline.

Include selected rooms/spaces, rooms followed by a space, level data, equipment and its type, and service records in the script's `reads`. Missing, open or unbounded geometry is unresolved. A part without an exact reciprocal record is not reported as connected. The read never applies model edits.

`npm run example -- material-flow-review --showcase` shows how to read a route between two selected rooms in the synthetic Showcase.
