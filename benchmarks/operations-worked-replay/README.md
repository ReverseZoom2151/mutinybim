# Worked synthetic operations replay

This local exercise builds two deliberately fictional native models: an
apparatus bay and a library reading room. The bay has a rolling opening and
an unknown occupancy count. The library has an ordinary swing opening and an
authored 18 occupants. Neither model comes from Station 9, a production site,
or a model-generated benchmark trace.

```sh
node --import tsx benchmarks/operations-worked-replay/replay.mts --record /new/output/directory
node --import tsx benchmarks/operations-worked-replay/replay.mts --verify /new/output/directory "$MANIFEST_SHA512"
```

In the first command, keep the printed manifest digest separately. The second
command checks that independent pin, rebuilds both fixtures and their approved
geometry amendments on disposable native models, and compares actual retained
bytes against the new replay. Use the same repository version and dependency
install for a byte-for-byte replay. No CLI command sends a model or an artifact
anywhere.

Run the scoped TypeScript check with
`npx tsc -p benchmarks/operations-worked-replay/tsconfig.json`.

## What to inspect

- Each asset retains two actual saved native models, drawn plan SVGs and static
  epJSON files. The opening moves 600 mm along its same wall in the bay and
  300 mm in the library. The fixed decks and plans must reflect the movement.
  Checking the unapproved edit must not change the baseline.
- Compare the operating windows within each geometry revision. The bay gains
  30 normal minutes and loses 30. The library loses 90 and gains none. The
  weather source and occupancy otherwise stay fixed. A schedule pinned to the
  other geometry revision is inadmissible.
- The bay's admitted motion is a gross geometric exercise on the revised
  window. The same opening timeline shifted back to 08:00 falls in setback and
  produces no aperture result. An over-limit peak likewise withholds output.
  Three assumed opening heights (−100/0/+100 mm relative to nominal) illustrate
  sensitivity, not measured site tolerances.
- The library's swing opening is deliberately unsupported by the rolling-door
  worksheet. Its phase values are unknown, not zero. Its static deck is
  available independently of motion acceptance.

The retained epJSON files are fixed checks of native geometry. They do not
include transient motion and nothing runs EnergyPlus, drives equipment, or
produces an energy or savings result. Declared durations use one authored local
standard day and do not infer real operator or occupancy behavior. The manifest
identifies evidence bytes, not signatures or authorization.
