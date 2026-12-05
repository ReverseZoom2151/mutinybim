# Utility boundary and connection evidence

`electrical.utilityBoundary` makes a saved-revision handoff without changing the model or an external agreement. It identifies a named point of responsibility by a native part and resolved electrical connector. It keeps both sides' stated responsibility, the receiving equipment, and any supplied modeled feeder separate. The location is the part's insertion position and base elevation. It is not a survey of the connection point.

List the outstanding information needed for the connection and provide the saved source reference for each known item. A source comparison verifies the pin on the drawing record, not a document's contents or any issuance authority.

- A project estimate and an independently recorded utility-issued charge have separate source pins, reference labels and native currency amounts. No amount is copied, converted or recalculated when the electrical design changes.
- The recorded electrical design carries separately typed apparent power, voltage and frequency and its own author reference. It is never inferred from the native feeder, a quote, or an approval. A voltage mismatch is flagged for review.
- A selected feeder is reported as matching only when both of its precise endpoints match. Name its logical source port when that differs from the demarcation connector on the same part. The presence of a modeled feeder neither proves a utility connection nor settles an outstanding input.

Run `npm run example -- utility-boundary --showcase` for the worked missing-evidence example. Use a saved revision and declare the exact part, level, feeder and all source underlay reads.
