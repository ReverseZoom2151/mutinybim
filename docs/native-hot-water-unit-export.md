# Native hot-water unit export

A host with the Thermal add-on can opt into one EnergyPlus 26.1 design-day topology through the existing `thermal.epjson` export target. This is separate from the default ideal-load export. It does not add a tool, change the model, select equipment or start the solver.

## Supported input

There must be one compiled space with a single native thermal-zone assignment to the named mechanical-equipment part. The district hot-water boundary with its internal pump and the terminal must both be placed on that level. One simple native supply pipe and one simple native return pipe must each connect exactly the declared ports at both ends, with the correct native services and flow directions. Additional assigned ventilation or thermal equipment, branches or fittings on the selected systems, or other connected services on the selected pieces are outside this first topology.

The host explicitly supplies the topology and component data. MutinyBIM does not infer a district boundary or coil from a name, select a manufacturer, or invent missing ratings. The host pins the model ID, saved revision and SHA-256 digest of the canonical saved model. The shape is defined by the exported `nativeHotWaterUnitEvidenceSchema` and `NativeHotWaterUnitEvidence` type. Quantity values are canonical SI, including kelvin for absolute temperature, kelvin for temperature difference, cubic metres per second for flow, pascals for pressure, and watts for power. Coil thermal resistance is in K/W and is inverted to write the coil UA in W/K.

With the add-on already active for the saved model, the host can use its existing writer boundary.

```ts
import { canonicalBytes, payloadDigest } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { nativeHotWaterUnitEvidenceSchema } from "@permitzip/bim-pack-thermal";

const evidence = nativeHotWaterUnitEvidenceSchema.parse({
  ...reviewedComponentEvidence,
  modelId: savedModel.modelId,
  revision: savedModel.revision,
  modelDigest: payloadDigest(canonicalBytes(savedModel)),
});
const artifact = exportTo("thermal.epjson", {
  model: savedModel,
  scope: { kind: "model" },
  project,
  timeStamp,
  options: { nativeHotWaterUnit: evidence },
});
```

The existing format without this option retains the ideal-load behavior. An explicit but invalid, stale or unsupported request refuses, without returning an ideal-load substitute. The native result is a district-water plant loop, named pump, recirculating zone unit with its cycling fan and water heating coil, and a single heating thermostat. This mapping does not account for ventilation or cooling, pipe heat losses or pressure drop, equipment selection, or project compliance. Hourly output requests report coil heat, fan electric power and pump electric power.

The [synthetic test](../packages/bim-pack-thermal/__tests__/native-hot-water-unit.test.ts) builds and reopens the model through native commands and exports through the registered host target. It is not a design or performance specification.
