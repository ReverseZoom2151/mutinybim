# Retained civil exchange receipt

After exporting a civil model, inspect the files you actually retained. The receipt reads an original and returned LandXML file, a saved native model JSON, a CAD file and an IFC file. It neither generates nor replaces those artifacts and never saves changes to a model.

```sh
node --import tsx tools/civil-exchange/cli.ts manifest.json > receipt.json
```

The manifest paths are relative to the manifest. Choose two exact source/return surface names, native element IDs and IFC GlobalIds. The IFC pairing is a supplied assertion checked for occurrence, type and the reader's conversion result. It is not inferred from names. Use `dxf` or `dwg` for the expected CAD format.

```json
{
  "artifacts": {
    "sourceLandXml": { "path": "original.xml" },
    "nativeModel": { "path": "saved.model.json" },
    "returnedLandXml": { "path": "returned.xml" },
    "cad": { "path": "retained.dxf" },
    "ifc": { "path": "retained.ifc" }
  },
  "selection": {
    "existing": { "sourceName": "Existing Grade", "nativeId": "gs-existing-grade", "returnedName": "Existing Grade", "ifcGlobalId": "0T6IPb_5n7fRO7cmyg8Q6d" },
    "proposed": { "sourceName": "Proposed Grade", "nativeId": "gs-proposed-grade", "returnedName": "Proposed Grade", "ifcGlobalId": "3YxwIhSVz90xY7HszDeHNy" },
    "cadFormat": "dxf"
  }
}
```

Each artifact entry can also supply `expectedDigest`, an independent `sha256:`, `sha384:` or `sha512:` pin. Mismatches fail before reporting. Each artifact's observed digest is SHA-384. A newly generated digest establishes which bytes were read, not who authored them or whether anyone approved them.

- LandXML/native comparison quantizes coordinates in millimetres at 0.001 mm, comparing point coordinates and triangle corner sets independent of input order, point IDs and face winding. It reports different meshes even if bounds and triangle counts agree. It does not evaluate CRS or vertical datum.
- CAD is a drawing-local vector readback with reader units, bounds and warnings. It does not reconstruct the native TIN or align the CAD datum. An absent unit stays unknown. The CAD reader's normalized units are not raw header tokens.
- IFC shows the selected terrain occurrence and representation reference, first-party import planning evidence, the reader's measured bounds when available, effective reader scale and dangling-reference count. An effective scale may use the IFC reader's fallback. A representation reference alone is not geometric equality. No candidate records are landed.
- Only the native TIN pair supplies cut/fill quantities, using the existing plan-overlap calculator. These are geometry volumes, not observed source quantities, cost, haul or a confirmation of the correct datum.
