# SHACL checks for an IFC relationship graph

This opt-in exported-graph check uses
[W3C SHACL Core](https://www.w3.org/TR/shacl/). It keeps STEP relationship
instances as nodes, so two equal-looking fills do not disappear into one RDF
edge. It provides deliberately narrow profiles, not an ifcOWL exporter or
a restriction on IFC tools generally.

From the repo root after `npm ci`:

```sh
node --import tsx tools/formal-verification/ifc/fixture.mts false > wall.ifc
node --import tsx tools/formal-verification/shacl/export-graph.mts wall.ifc > wall.nt
```

The export is N-Triples. Nodes are identified by their source IFC digest plus
STEP record number. The tool projects only IFC4X3_ADD2 door/window occurrences,
walls, openings, fills, voids and their GlobalIds. The shape expects at least
one door/window and asks if each such occurrence fills exactly one real
opening, with exactly one void relationship to a wall with a valid-looking
GlobalId. Roof lights or doors hosted by other elements aren't supported in
this profile. It does not check dimensions, geometry, property delivery,
GlobalId uniqueness or building-code rules.

Use a separately installed SHACL checker, not an npm/application dependency.
The fixture was run with the Apache-2.0 [pySHACL](https://github.com/RDFLib/pySHACL)
0.40.2. One reproducible choice is:

```sh
python -m venv .venv-shacl
.venv-shacl/bin/python -m pip install pyshacl==0.40.2
.venv-shacl/bin/python tools/formal-verification/shacl/check-graph.py wall.nt
```

On Windows use `.venv-shacl\Scripts\python.exe`. The check reads local
N-Triples and the built-in Turtle shapes. It doesn't load remote graphs,
run custom extensions, or infer extra statements. Exit 0 means the projection
conformed to the profile, exit 1 a validation mismatch, and exit 2 a setup or
parse error. The JSON result includes graph and shape hashes and the machine
identifiers for violated constraints. Don't send project graphs to an external
service to use this tool.

The [fixture runner](../ifc/README.md#combined-interop-fixture-run) tests a
normal exported door and rejects a missing fill, a duplicate fill, a host
of the wrong class, and a model to which the profile has no applicable filler.

## Duct network profile

The opt-in `network` profile projects selected IFC4X3_ADD2 duct segments,
unitary equipment, storeys, types, and distribution systems. It requires a
duct and a unitary equipment occurrence in scope. Both kinds must be contained
once by a storey. Unitary equipment must be assigned one unitary equipment
type. A duct must be in exactly one distribution system in this profile.
Ordinary IFC groups are not system membership. Equipment may be in several
systems and its membership is not tested.

```sh
node --import tsx tools/formal-verification/shacl/export-graph.mts rooftop.ifc network > network.nt
.venv-shacl/bin/python tools/formal-verification/shacl/check-graph.py network.nt --profile network
node --import tsx tools/formal-verification/shacl/network-fixtures.mts .venv-shacl/bin/python proof-network-graph
```

The last command builds and exports the synthetic `rooftop-unit` example
through the ordinary script and IFC export. It checks four ducts and one
unitary equipment occurrence, then isolates three faults in otherwise intact
files. A fourth control with no network in scope does not pass. The verifier
saves the actual IFC and graph, findings, shape hashes, and an evidence packet.
This is not a general IFC schema, placement, port, or network correctness check.
