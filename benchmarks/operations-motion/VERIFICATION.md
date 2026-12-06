# Synthetic opening motion on an operator clock

This offline benchmark reads an actual fictional native opening and models
only its stated gross clear height over one reference day. It uses the same
local-standard-time operating windows as the synthetic operations snapshot
check. Nothing is sent to a controller.

```sh
node --import tsx benchmarks/operations-motion/verify.mts /new/output/directory
```

The runner builds and applies the small drawing to a disposable in-memory
fixture only. It doesn't update a saved project. It produces the native
plan SVG, a static epJSON, and a report in a new directory.

- Only the stored ROLLINGUP tag, 3,000 mm gross width and 2,400 mm gross height
  are read from the test opening. Intermediate height is linear between
  supplied knots. The 2,200 mm virtual limit and 250 mm modeled allowance
  are explicit exercise inputs. They are not site measurements, real
  tolerances, operating recommendations or a clearance certification.
- The 1,800 mm example stays inside its virtual limit with 150 mm remaining
  after the allowance. Its gross geometric maximum is 5.4 m². A 2,100 mm
  maximum is held with a −150 mm difference. A delayed otherwise-valid
  trajectory is held when it crosses the operator's 09:30 setback boundary.
- A different door operation, wrong opening ID, gross-envelope overrun or
  different clock is refused. Rejected motion produces no aperture rows.
- The fixed door is present in the existing epJSON. Motion timelines are
  **not** translated into dynamic thermal inputs, even when the geometric
  worksheet accepts them. The compiler stays deterministic and the native
  model is not altered by the review. No effective airflow, leakage,
  thermal output, EnergyPlus solve or native operation is inferred.
