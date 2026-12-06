# Opt-in operational phase artifact proof

The [fast CI change (#543)](https://github.com/permitzip/mutinybim/pull/543)
runs the model checks and their mutations, not an operational simulation. The
[existing heavy EnergyPlus tier](../energyplus/README.md) runs sizing with
`-D`. Sizing peak loads in W cannot establish interval energy for departure,
return or recovery.

The public [bay-door choreography notebook](https://github.com/5hyycjb77y/mutinybim-mixer/blob/main/notebooks/05_bay_door_choreography.ipynb)
reruns the departure's model geometry. It summarizes a prior two-assumption
energy comparison without rerunning it, and leaves return motion as an
exercise. Its [pinned fork](https://github.com/5hyycjb77y/mutinybim/tree/3c345eb278ae89cfe76a26f65e8b0f6d3dac9f13)
does not supply the paired per-phase solver artifacts used by that summary.
No notebook, prior run or real building is replayed here.

## What this verifies

This is the separate, opt-in artifact-checking prerequisite. It records
**manufactured** interval energy for two placeholder assumption labels, each
with a baseline and option. It never executes an airflow model, EnergyPlus,
motion control or the existing fast tier. The interval counters, phase tags
and elapsed clock are test inputs, not physical measurements. No facility,
weather or savings claim follows.

```sh
python -B benchmarks/station-9/heavy/operational-phases/replay.py record-synthetic /new/output
python -B benchmarks/station-9/heavy/operational-phases/replay.py verify /new/output "$MANIFEST_PIN"
python -B -m unittest discover -s benchmarks/station-9/heavy/operational-phases
```

Keep the manifest pin printed by the first command in a separate trusted
record. The verifier reopens the manifest and 13 exact artifacts, binds each
normalized CSV to its declared clock, motion tags and assumption, and reports
baseline, option and signed difference separately for the three phases. It
normalizes interval Wh to J, and rejects power units, missing/duplicate
intervals, and intervals crossing a phase boundary. A straddling total
cannot be apportioned without more detailed evidence. The option changes only
the departure tag. Unchanged return and recovery inputs do not require new
output energy to equal the baseline.

The CLI records SHA-512 pins and accepts the approved SHA-256/384/512 lengths
when replaying trusted pins. A successful replay identifies byte consistency
and arithmetic only. It refuses to interpret a real solver record under the
manufactured format.

A genuine operational heavy run remains separate. It needs a reviewed
departure, return and recovery input set, the actual definitions of both
airflow assumptions, a pinned runnable solver, and independently retained
phase-aligned outputs. A future adapter can normalize those records after
their origin and units have been checked. The public headline and sizing
artifacts are not substitutes.
