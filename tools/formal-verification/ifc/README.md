# IFC exchange verification pilot

This is an opt-in developer check. It changes no editor, production IFC write,
MCP tool, CI job or runtime dependency. The fixture is a synthetic wall with a
door, written by the ordinary MutinyBIM export path.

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
for this pilot to `ef30e6f76122b6b819eaec52f5db98512cecdc8c`, together with the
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
