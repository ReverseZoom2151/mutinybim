# Synthetic operating-phase evidence

This is an offline sequel to the opening-motion benchmark. It consumes that
benchmark's retained **synthetic** report and actual static epJSON, checks the
report against a separately retained SHA-512 pin, and reads only its accepted
geometric aperture. It cannot run EnergyPlus or send operating instructions.

```sh
node --import tsx benchmarks/operations-motion/verify.mts /new/motion-directory
node --import tsx benchmarks/operations-phase-review/verify.mts /new/motion-directory "$RETAINED_REPORT_PIN" /new/review-directory
```

Keep a `sha512:` digest of the original motion report file separately before
using it to review a retained run. The review additionally checks the
original epJSON bytes against the digest already recorded in the motion
report. The synthetic imported reference matches the exact model and motion
pins for this fixture. A changed fixture is not silently compared.

The three intervals named departure, return and recovery are clock labels
only. They do not predict behavior or comfort. Results distinguish these
sources explicitly.

- **Calculated geometry.** Integral of the gross aperture over each selected
  interval in m²·s, using the existing worksheet's linear motion assumption.
  The sample produces 162, 121.5 and 40.5 m²·s.
- **Imported mock reference.** Two deliberately synthetic values declared in
  the fixture. The missing recovery row remains null. Neither imported
  value is measured telemetry or a simulation result.
- **Assumed sensitivity.** Two hypothetical multipliers on the geometric
  quantity alone. Neither is an airflow or leakage factor. No airflow model
  was supplied, the epJSON contains no dynamic aperture adapter, and all
  energy result fields are null.

A genuine zero aperture remains zero. Missing/withheld motion or a phase
outside its defined interval remains unavailable. Wrong intervals, units and
duplicate mock rows are refused. Do not extrapolate this worksheet to a
facility or mistake the static design-day file for an operations run.
