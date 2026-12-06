# Synthetic operations handover snapshot

This local benchmark records one reference-day operating schedule and one
operator variant from an existing synthetic Showcase model. It only compares
minutes labelled normal or setback. Neither label controls equipment.

```sh
node --import tsx benchmarks/operations-snapshot/verify.mts --record /new/path
node --import tsx benchmarks/operations-snapshot/verify.mts --verify /new/path "$BASELINE_PIN" "$SCENARIO_PIN"
```

Record into a new directory. Keep the two SHA-512 pins printed to stdout in a
separate trusted record before reopening. Verification reconstructs the native
model and both views, verifies retained drawing and weather bytes against
that basis, and checks both scenario snapshots against the separately
retained pins. These are content pins, not signatures or issued drawings.

The native source is the Studio and Data Hall Showcase, not Station 9 or a
real handover package. The model revision, actual plan SVGs, original authored
design-day values, fixed local standard time and explicit model occupancy
fields are held. Studio's declared 12 people and Data Hall's unrecorded count
stay distinct. The schedule windows do not change either occupancy basis.

The sample shifts Studio to an earlier start and earlier finish and shortens
Data Hall's normal schedule. The diff reports the exact added and removed
half-open intervals. Controls reject changed model revisions, drawings,
weather or occupancy, overlapping windows, repeated scope entries and
tampered pins. No daylight-saving, EPW, annual energy, comfort, occupancy
forecast, transfer permissions or control execution is inferred. No solver
runs and no source model is edited.
