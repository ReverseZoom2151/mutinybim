# Share one finding with its IFC

The local review script writes a BCF 2.1 ZIP for one native lint finding beside
the exact IFC that was reviewed. It reads a saved MutinyBIM model snapshot and
the already-written IFC. It does not publish an issue, change either input,
or create another IFC.

Keep the original saved kernel model JSON and the IFC writer's inputs when you
export. Make a separate recipe JSON file with those inputs, for example:

```json
{
  "writer": "0.1.0",
  "modelId": "sample-warehouse",
  "revision": 4,
  "project": { "id": "sample-review", "name": "Sample Warehouse" },
  "timeStamp": "2026-12-01T10:00:00Z",
  "fileName": "Sample Warehouse.ifc"
}
```

Use the original `BIM_IFC_VERSION`, project ID and name, UTC export timestamp,
and file name as written in the IFC header. If the original used them, include
`project.number`, `project.description`, `author`, or `organization`. The
offline script can replay the built-in and first-party export path. An older
writer that produces different bytes, a custom export it cannot replay, and a
file produced from other inputs are refused. Byte matching verifies the file
against the supplied saved snapshot and recipe, not whether an organization
approved or issued it.

List the findings from the paired revision that have verified native targets:

```sh
node --import tsx scripts/bim/export-review-bcf.mts snapshot.json recipe.json "Sample Warehouse.ifc" --list
```

Copy one ID from the left column. Keep the quotes around the ID, which can
contain a pipe character:

```sh
node --import tsx scripts/bim/export-review-bcf.mts snapshot.json recipe.json "Sample Warehouse.ifc" --finding "clash-hard:ra-s1|sa-s1" --out review.bcfzip
```

The output contains one topic, a selection of components, the model revision,
and SHA-256 digests of the paired IFC and canonical model snapshot. Send the
IFC alongside the ZIP. A component ID is included only when the native writer
mapped that element and that GlobalId appears exactly once in the actual IFC.
Linked targets aren't included. The script refuses a finding if any of its
targets can't be verified.

The script recomputes findings with the default native lint settings at that
revision. It does not read a hosted review decision or assign a topic status.

This is **selection-only BCF 2.1** using the optional-camera structure in the
[buildingSMART BCF 2.1 specification](https://github.com/buildingSMART/BCF-XML/blob/v2.1/Documentation/README.md).
It includes no camera, screenshot, clipping, or scene visibility capture. It
doesn't offer BCF import, BCF 3.0, or a hosted issue workflow.

The snapshot and IFC are capped at 16 MiB each, the snapshot at 5,000 records,
and the finding at 20 native components. The command times out after 30 seconds
of worker time and never overwrites an existing output.
