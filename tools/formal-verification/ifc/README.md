# IFC exchange verification pilot

This is an opt-in developer check. It changes no editor, production IFC write,
MCP tool, CI job or runtime dependency. The fixture is a synthetic wall with a
door, written by the ordinary MutinyBIM export path.

## GlobalId and reference integrity

Run the standalone read-only check on a local export:

```sh
node --import tsx tools/formal-verification/ifc/fixture.mts false > wall.ifc
node --import tsx tools/formal-verification/ifc/check-integrity.mts wall.ifc
node --import tsx --test tools/formal-verification/ifc/check-integrity.test.mts
```

The check covers valid, unique GlobalIds on IfcRoot instances and closure of
local STEP references, including references inside lists and typed values.
GlobalIds are compared case-sensitively across objects, property definitions,
and relationships. STEP numbers are not object identities. They are used
only to resolve local references and identify offending records in diagnostics.

The checker uses the repository's STEP reader and the installed web-ifc
IFC4X3 class metadata. It does not initialize WASM or add a dependency.
It accepts UTF-8 STEP files declaring IFC4X3_ADD2, up to 32 MiB, with one
plain DATA section and simple entity instances. It refuses incomplete input,
unsupported syntax or entity classes, duplicate STEP instance numbers, and
files with no IfcRoot instances. It does not validate IFC attribute types,
reference target classes, geometry, or schema WHERE rules.

Exit 0 means the scoped checks pass. Exit 1 means they found an invalid or
duplicate GlobalId or a missing local reference target. Exit 2 means the file
could not be checked. The JSON result has the source SHA-256, instance counts,
and explicit findings. Tests use the actual exporter and independently change
GlobalIds or references, including inside typed aggregates. A reordered and
renumbered version of the same export still passes.

## Delivery requirements (IDS)

After the repo's normal `npm ci`, use local Node 22+ and Python 3.11+ with its
standard library. Run from the repository root:

```sh
node --import tsx tools/formal-verification/ifc/fixture.mts false > wall.ifc
python tools/formal-verification/ifc/check-ids.py tools/formal-verification/ifc/wall-delivery.ids wall.ifc
```

The version 1.0 [buildingSMART IDS](https://github.com/buildingSMART/IDS)
fixture requires a non-null `IFCBOOLEAN` value for
`Pset_WallCommon.IsExternal` on at least one exactly matching `IFCWALL`.
Both `false` and `true` pass. Replacing `false` with `missing` in the fixture
command leaves that property out and demonstrates exit 1.

The checker deliberately accepts one small IDS profile: literal, exact
`IFCWALL`, `IFCDOOR`, `IFCWINDOW`, or `IFCSLAB` applicability with a minimum
of one match, plus one required Boolean property per specification. It
recognizes direct property sets and occurrence-over-type precedence. It rejects
unsupported requirements, input schemas and ambiguous property definitions
instead of reporting a pass for them. It is not a general IDS implementation,
an XML schema validator, a geometry/fidelity check, or a full IFC validator.
There is no network access or external XML entity resolution. Limits are
64 KiB for IDS and 32 MiB for IFC.

Exit codes are 0 for all listed requirements passed, 1 for a mismatch or no
applicable occurrence, and 2 for input the checker cannot evaluate. A completed
result is JSON with file digests, the exact evaluated requirement, and the
per-GlobalId result. Don't treat an absence of results as a delivery pass.

The authoring fixture and two control exports were independently checked with
IfcTester 0.9.0. IfcTester is LGPL and was used for external corroboration only.
It isn't needed or installed by this repository.

## Fidelity of one import proposal receipt

The optional checker accepts a JSON report from an import and a separately
supplied list of expected claims:

```sh
node --import tsx tools/formal-verification/ifc/check-fidelity.mts import-report.json expectations.json
```

Each expectation names the occurrence by its source GlobalId, the array
(`fieldChecks` or `openingGeometryChecks`), its claim label, the expected
outcome, and both typed values. The checker refuses false consistency such as
a receipt calling unequal values preserved. A missing row on a bounded or
older receipt does not count as passing. This checks the recorded evidence,
not a fresh measurement of arbitrary IFC geometry.

To generate and compare real receipts, use a worktree containing
[#443's import evidence](https://github.com/permitzip/mutinybim/pull/443), pinned
for this pilot to `ef30e6f76122b6f9572601ffab29165f0c80d845`, together with the
verification changes. Run:

```sh
node --import tsx tools/formal-verification/ifc/fidelity-fixtures.mts proof-fidelity
```

The output directory must not exist. Three actual local import proposals
cover an unchanged door, a source bottom shifted by 75 mm, and an ambiguous
source fill chain. Each fixture independently names expected source and stored
values and the runner also inspects the landed door's stored host GlobalId
and plan position. Main remains unchanged. This check is expected to fail on a
checkout predating #443's report fields. The standalone receipt checker remains
usable on a separate checkout with a real report JSON from the #443 branch.

## Combined interop fixture run

Install the optional external SHACL validator in a disposable virtual
environment as described in the [SHACL guide](../shacl/README.md). Then pass
that environment's Python executable:

```sh
node --import tsx tools/formal-verification/ifc/interop-fixtures.mts /path/to/venv/bin/python proof-interop
```

This runs positive and negative IDS and SHACL fixtures, and exercises the
standalone receipt checker's false-pass rejection. It does not claim #443's
end-to-end result. Both fixture runners emit `evidence.json` beside their
input/output artifacts and identify the checkout revision, scope, result,
tool version and file hashes. These are fixture-level results, not formal
proofs about the full application or about building-code compliance.


## Scoped exchange rehearsal (backlog items 68, 69, 72 and 73)

Run the pair checker, the synthetic controls, or the real import–land–export
suite after the repository's normal Node setup:

    node --import tsx tools/formal-verification/ifc/exchange-semantics.mts source.ifc result.ifc
    node --import tsx --test tools/formal-verification/ifc/exchange.test.mts
    node --import tsx tools/formal-verification/ifc/exchange-run.mts proof-exchange

The pair checker retains product GlobalId, class, name, and PredefinedType for
walls, slabs, doors, and windows. It checks direct, single-value occurrence
properties by set and property name including their typed values and supported
explicit SI units, containment endpoints, host/filler pairs, and hosted unfilled
openings. Relationship and property-set STEP handles are not identifiers.
The checker does not compare the GlobalIds of regenerated fill, void or property
set records. The integrity checker still validates identities and references on
each side. Unsupported property shapes, quantities and inheritance are not
compared. It reports scoped skips and refuses unsupported single-value unit syntax,
ambiguous duplicate facts, failed integrity and empty applicability. Exit 0 means
the projected facts match, exit 1 means they differ, and exit 2 means the scoped
comparison could not run. This does not substitute for IFC schema validation,
geometry comparison or full graph equivalence.

The exchange suite writes hashed IFC and JSON artifacts in a new directory. It
runs actual MutinyBIM authoring/export, read/plan/land and re-export without an
intervening edit. The handwritten metre fixture is not derived from a MutinyBIM
export. It retains its wall's GlobalId, origin and axes after converting to
millimetres, while its unrecognized occurrence property is lost. The native
wall/door fixture retains its 14 projected facts and measured placements. Those
are deliberately separate results, not a global success score. Up to ten
user-supplied paths can follow the new output directory to try further local
files within the profile. Do not commit client data or publish such artifacts.

The placement observer composes supported IfcLocalPlacement and
IfcAxis2Placement3D chains from STEP with no import geometry or kernel transform
helper. It reads one 3D Model context, the project's metre or millimetre unit,
TrueNorth and supported IfcMapConversion coordinates. The exported 90-degree
fixture compares independently specified metres and directions. Altering the
true-north direction or map scale fails the pinned expectations. The report
does not claim site georeference round-trip support, grid or linear placement,
geodetic conversion or arbitrary body fidelity.

The account checker compares raw in-scope occurrence IDs to the reader,
conversion plan, real landed state and independently observed landing refusals.
Reader aggregate totals reconcile classes when unreadable details are capped.
A missing receipt row is never evidence by itself that the product was unread.
The authority fixtures include 183 occurrences with 180 displayed and an actual
sequencer refusal after a synthetic id collision on an isolated proposal branch.
The refused row is displayed as linked in the product receipt, and the verifier
keeps those distinct. Main is not changed. This does not report completeness
across classes outside the stated IFC occurrence profile.
