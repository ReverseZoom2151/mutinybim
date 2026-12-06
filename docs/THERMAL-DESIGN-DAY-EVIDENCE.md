# Review native EnergyPlus design-day evidence

Use `mechanical.thermalDesignDayBasis(ctx)` to read the compiled epJSON digest,
solver method, source of effective space inputs, and design days for the
script's model slice. Include levels and the relevant spaces, envelope and
load records in the reads. The script does not invoke a solver. A read
inside an authoring preview describes the staged model and labels its
starting revision. For review of a saved version, run a separate read
after applying the authoring edits.

Run `npm run example -- thermal-design-day-receipt` for one synthetic native
zone. It demonstrates 95 °F and 14 °F authored design-day temperatures
normalizing to 35 °C and −10 °C. Native records store those temperatures in
Celsius, not the original entry unit. The same receipt names design-day and
load defaults where the model did not supply the facts.

To run the same synthetic snapshot through the local native worker:

```bash
npm run example -- thermal-design-day-receipt --out ./thermal-example
# In another terminal, with an installed EnergyPlus 26.1 binary on PATH:
HOST=127.0.0.1 node --import tsx services/thermal-worker/src/server.ts
node --import tsx services/thermal-worker/examples/design-day-receipt.mts \
  ./thermal-example/thermal-design-day-receipt.model.json
```

The example runner sends the saved snapshot only to a loopback worker (port
8090 by default). It exits nonzero when evidence is unavailable or unresolved.

The existing `POST /api/thermal/run` path to a configured native thermal
worker returns additional `result.nativeDesignDayReceipt` evidence for a
design-day run without an EPW weather file:

- A `read_back` receipt names the model and revision, the exact epJSON bytes
  supplied to the worker, the EnergyPlus build observed in the run log, and
  the native tabular CSV digest. It contains one heating and one cooling row
  for every compiled zone, with separate calculated and user-sized sensible
  loads in watts and air volume flow in m³/s.
- `unresolved` means the input bytes, run mode, exact build, completed native
  run without severe errors, or required sizing tables could not be tied to the
  compiled zones. An older worker may not provide the required input digest.
  Missing rows and columns are not reported as zero.
- The normalized digest is stable across repeated sizing runs with the same
  source snapshot and result. The raw CSV digest can also change when
  report metadata, such as a run timestamp, changes.

The readback does not infer a latent component from a sensible value. It is
separate from existing thermal writeback and never applies commands. A
reference solver, annual EPW run, or draft input review is not a native
design-day receipt. The evidence records what the solver received and
reported, not whether the assumptions or loads are approved for design.

## Compare saved design-day artifacts offline

For each run, keep the exact epJSON, native sizing CSV and native error log
alongside the readback receipt. Use a small bundle JSON file to name the
four paths, relative to itself. For example:

```json
{
  "declaredOrigin": "retained_native_artifact",
  "receipt": "receipt.json",
  "epJson": "input.epJSON",
  "nativeCsv": "eplustbl.csv",
  "nativeErr": "eplusout.err"
}
```

Use `synthetic_fixture` for fabricated output. A reviewed head JSON file
supplies `modelId`, `modelRevision` and `epJsonDigest` from its saved input
basis. The comparator does not look up or authorize that head.

```bash
node --import tsx services/thermal-worker/examples/compare-design-day-receipts.mts baseline.json candidate.json head.json
```

The command replays the saved CSV/log against the receipt and exact input
bytes. It does not start a worker or write back. It reports exact compiled
drift for design-day weather/site, envelope, loads, schedules and other
sections. For aligned native spaces it returns descriptive sensible watts and
airflow deltas, not an attribution of cause. An older revision is labeled
historical relative to the supplied head. A different engine build, weather,
space set, source declaration, unclassified input change, inconsistent pin
or failed/unresolved run blocks numeric deltas. A blocked comparison still
returns a JSON report and exits with status 2. Unreadable arguments exit with
status 1. This is not annual energy, equipment performance, or authentication
of who supplied the saved evidence.
