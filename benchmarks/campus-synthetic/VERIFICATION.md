# Synthetic campus output verification

Run the read-only matrix from a checkout with its dependencies installed.

```sh
node --import tsx benchmarks/campus-synthetic/verify.mts
```

The command exits nonzero if an assertion fails. It emits JSON to stdout and
does not write or publish an export. If retaining the result, redirect stdout
to a new report file. The report's timings describe that run only.

## Scope of the checks

| Output | Studio | Data Hall |
| --- | --- | --- |
| GLB | Exact selected floor slab and supply segment | Exact selected floor slab and tray segment |
| Plan SVG | Restroom marker present, Data Hall markers absent | West Pod marker present, Restroom marker absent |
| Section SVG | Levels 1 and 2, no Data Hall markers | Not checked |
| Drawing-set PDF | A-101, one page with one view | S-151, one page with one view |
| Element-scoped IFC | Refused without bytes | Refused without bytes |
| Energy analysis | Not run | Not run |

The GLB assertion decodes the emitted JSON and binary chunks. It checks the
exact native IDs, exported positions in distinct site-coordinate bands, and
the mesh receipt checksum. Both slabs share the native L1, so a level filter
alone could not isolate them.

PDF page counts come from reopening the rendered bytes. A-151 is a negative
control. It is also one page, but its view list includes the combined campus
overview. Choosing a sheet does not make it building-only. The SVG label
checks are fixture tests, not evidence that every primitive or data field
in a view is isolated. The matrix does not prove a full building export,
privacy access control, or simulation readiness.
