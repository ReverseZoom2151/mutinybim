# Headless IFC exchange and independent readback

`mutiny export ifc` still writes IFC4X3_ADD2 by default. Use `--schema IFC4` to explicitly request the bounded architectural exchange profile. The profile shares the native writer's STEP construction, but has its own source gate, target layout and value checks before serialization. It does not relabel an already written IFC4X3 file.

The IFC4 profile accepts simple straight, centred, constant-height walls on named storeys and their rectangular hosted doors and windows. It writes the explicitly supported wall/opening fields, the local and shared placement frames, storey and opening relationships, and organization phase metadata.

The same bounded target supports straight round or rectangular ducts, pipe segments and their two-port elbows for supply air, heating water supply and civil stormwater. It checks same-storey reciprocal joints, placements, exact system membership and supported body types. Pipes carry both nominal diameter and the outside diameter of their swept geometry, with material on pipe segments. Elbows remain open tessellated surfaces, not pressure-tight solids. A surveyed site may carry an explicitly named metre CRS, declared horizontal/vertical datum names, and a positive uniform grid scale anchored at the authored base point. Sloping native terrain is exported as one closed prism per TIN triangle. The default IFC4X3_ADD2 output is unchanged.

The target refuses unsupported kinds, unknown architecture fields, unnamed extension data, flex, insulation, branches, separate equipment connections, unsupported service designs, flat terrain with no complete triangulated body, benchmark records, non-metre CRS and climate/location data. Sheets, views and decision records are outside the claim. It does not silently substitute geometry or switch schemas on failure. Refusal leaves the target untouched.

## Try it on synthetic data

From a checkout with the usual Node dependencies installed:

```sh
npm run example -- ifc-interchange-architecture --out ./exchange-proof
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-architecture.model.json --out ./exchange-proof/witness-ifc4.ifc --schema IFC4 --time 2026-12-04T00:00:00Z
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-architecture.model.json --out ./exchange-proof/witness-ifc43.ifc --schema IFC4X3_ADD2 --time 2026-12-04T00:00:00Z
```

With optional IfcOpenShell 0.9.0 available in a separate Python environment, run the independent example checker. It does not import the Mutiny IFC reader or use its writer receipt as an oracle.

```sh
python tools/ifc-interchange/review_architecture_ifc.py ./exchange-proof/witness-ifc4.ifc --schema IFC4 --negative-controls --compare ./exchange-proof/witness-ifc43.ifc
```

The checker independently reopens both files and checks exact schema, EXPRESS rules, class and stable identities, project units, the placement chain and shared transform, containment, void/fill endpoints, tessellated bodies, net wall volume, and selected phase and opening properties. It rejects a missing fill, missing body and incorrect length unit even if the remaining entities can be read. The JSON is pinned to the files' byte digests. This is example-specific evidence, not an arbitrary model equivalence checker, a general IFC4 exporter, a benchmark acceptance result, or a claim of DXF or DWG parity.

The IFC4 opening and wall relationship and schema layouts are described in the official buildingSMART documentation. [IfcOpeningElement](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcproductextension/lexical/ifcopeningelement.htm) · [IfcWall](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2/HTML/schema/ifcsharedbldgelements/lexical/ifcwall.htm)

## Service and surveyed-site example

```sh
npm run example -- ifc-interchange-services-site --out ./exchange-proof
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-services-site.model.json --out ./exchange-proof/services-ifc4.ifc --schema IFC4 --time 2026-12-05T00:00:00Z
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-services-site.model.json --out ./exchange-proof/services-ifc43.ifc --time 2026-12-05T00:00:00Z
python tools/ifc-interchange/review_services_site_ifc.py ./exchange-proof/services-ifc4.ifc --compare ./exchange-proof/services-ifc43.ifc --negative-controls
```

Independent readback checks the elevated duct offset, the heating-water pipe bend, a buried storm pipe and two nonlevel terrain faces. It verifies stable products, classes, paths, units, ports, junction directions, section sizes, and the distinct survey transform. The strict target writes one slot in `IfcCartesianPointList3D` where IFC4.3 writes two. This exercise does not cover grading calculations, drainage capacity, all routed designs or IFC acceptance by an external benchmark. [buildingSMART IFC schema releases](https://technical.buildingsmart.org/standards/ifc/ifc-schema-specifications/)

## Data hall pathways

The bounded IFC4 writer can also preserve level tray and busway coordination
envelopes from the native data-hall layout once the native route profile is
available. It keeps two separate systems and product classes: open data tray
uses `IfcCableCarrierSegment.CABLETRAYSEGMENT` and an open U-section, while
busway uses `IfcCableSegment.BUSBARSEGMENT` and the authored enclosed
rectangular envelope. The busway bend is explicitly a user-defined
coordination envelope. Practical path support is straight runs and the same
native two-port bends. Internal ports must sit on their actual native cut
faces, coincide and face in opposite directions. Width, height and any open
wall thickness are recorded on the IFC4 ports in `MutinyBIM_PortProfile`.

The same example exports separate chilled-water supply and return paths and
does not infer electrical capacity, conductor counts, catalogue fittings,
clearance, installation specs or native re-import behavior.

```sh
npm run example -- data-hall-route-review --out ./exchange-proof
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/data-hall-route-review.model.json --out ./exchange-proof/hall-ifc4.ifc --schema IFC4 --time 2026-12-05T00:00:00Z
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/data-hall-route-review.model.json --out ./exchange-proof/hall-ifc43.ifc --time 2026-12-05T00:00:00Z
python -B tools/ifc-interchange/review_data_hall_ifc.py ./exchange-proof/hall-ifc4.ifc --compare ./exchange-proof/hall-ifc43.ifc --negative-controls
```

The independent reader verifies the exact schemas and EXPRESS, length
units, storey and member identity, 24 ports,
eight joints at the cut faces, and the difference in tessellated section
volumes. It rejects a parseable file with a missing link or reclassified tray.
