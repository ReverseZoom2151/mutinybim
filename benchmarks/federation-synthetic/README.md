# Synthetic federation restart witness

Run this on the local C7 federation CLI from #584, with repository dependencies
installed.

```sh
node --import tsx benchmarks/federation-synthetic/verify-restart.mts
```

This on-demand smoke test uses the real `mutiny` executable in independent
processes. It saves a retained and a current model for each of two disciplines.
Native construction stages supply the planned activities from the reopened
source bytes. Both models have the same local wall and stage IDs. The source
pin, not the name, distinguishes them.

Two CLI processes prepare milestone records on disk. The witness then moves
the entire input folder and starts fresh CLI processes to read and compare it.
The current model checks preserve the previous review basis, proposed/linked
scope, and a separate cited synthetic field note. A completed planned activity
with no field note is still not observed. An observed in-progress member may
be distinct from the scheduled activity.

The witness independently decodes both GLBs. Coordination includes exactly
both registered positions in the local metre/y-up basis, including the
structure model's rotation and vertical offset. Observed mode contains only
its one observed member. A changed snapshot hidden by the date/mode filter is
refused without output, and a file collision cannot overwrite an accepted GLB.
The original four model-file hashes are rechecked at the end.

The JSON result gives a new `mutiny-native-federation-*` folder below the
system temporary directory. The folder retains the synthetic source models,
milestones, GLBs and full reports. It does not use or change any other project
files. This is not a test of editor playback, hosted storage, permissions,
survey control or the authenticity of real field observations.
