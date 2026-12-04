"""Exercise four IDS facets with independent positive and negative IFC fixtures."""

import argparse
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import subprocess
import sys

import ifcopenshell
import ifcopenshell.guid
from ifctester import ids


def guid(counter):
    # Stable synthetic IDs dedicated to the fixture overlay.
    return ifcopenshell.guid.compress(f"{counter:032x}")


def artifact(path):
    return {"path": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def make_model(source, fault):
    model = ifcopenshell.file.from_string(source)
    walls = model.by_type("IfcWall", include_subtypes=False)
    if model.schema_identifier != "IFC4X3_ADD2" or len(walls) != 1:
        raise ValueError("Expected the synthetic fixture with one IFC4X3_ADD2 wall")
    wall = walls[0]
    if wall.PredefinedType is not None or len(wall.IsTypedBy) != 1:
        raise ValueError("The occurrence must inherit predefined type from one exported relationship")
    wall_type = wall.IsTypedBy[0].RelatingType
    if not wall_type.is_a("IfcWallType") or wall_type.PredefinedType != "NOTDEFINED":
        raise ValueError("The exported wall type must be the generic NOTDEFINED specimen")
    wall_type.PredefinedType = "MOVABLE" if fault == "type" else "STANDARD"
    system = model.create_entity("IfcClassification", Name="Synthetic exchange classes")
    tag = model.create_entity("IfcClassificationReference", Identification="WALL-02" if fault == "classification" else "WALL-01",
                              ReferencedSource=system)
    model.create_entity("IfcRelAssociatesClassification", GlobalId=guid(63), RelatedObjects=[wall], RelatingClassification=tag)
    material = model.create_entity("IfcMaterial", Name="Unspecified board" if fault == "material" else "Synthetic wall board")
    model.create_entity("IfcRelAssociatesMaterial", GlobalId=guid(64), RelatedObjects=[wall], RelatingMaterial=material)
    props = [prop for relation in wall.IsDefinedBy if relation.is_a("IfcRelDefinesByProperties")
             and relation.RelatingPropertyDefinition.is_a("IfcPropertySet")
             and relation.RelatingPropertyDefinition.Name == "Pset_WallCommon"
             for prop in relation.RelatingPropertyDefinition.HasProperties if prop.Name == "IsExternal"]
    if len(props) != 1 or not props[0].NominalValue.is_a("IfcBoolean") or props[0].NominalValue.wrappedValue is not False:
        raise ValueError("The exported wall must carry the authored Boolean False control")
    if fault == "property":
        props[0].NominalValue = model.create_entity("IfcLabel", "false")
    return model, wall.GlobalId


def run(source_path, output):
    source = source_path.read_text(encoding="utf-8")
    output.mkdir()
    profile = Path(__file__).with_name("wall-exchange.ids")
    profile_copy = output / profile.name
    profile_copy.write_bytes(profile.read_bytes())
    source_copy = output / "native-wall.ifc"
    source_copy.write_bytes(source_path.read_bytes())
    cases = {"match": None, "type": "Entity", "classification": "Classification", "material": "Material", "property": "Property"}
    records = []
    for name, failing_facet in cases.items():
        specimen, wall_id = make_model(source, name)
        filename = output / f"{name}.ifc"
        specimen.write(filename)
        # Reopen the generated exchange, and validate the actual IDS 1.0 XML using the bundled XSD.
        ids_file = ids.open(str(profile_copy), validate=True)
        ids_file.validate(ifcopenshell.open(filename), should_filter_version=True)
        if len(ids_file.specifications) != 1:
            raise ValueError("Expected one named specification")
        spec = ids_file.specifications[0]
        if [entity.GlobalId for entity in spec.applicable_entities] != [wall_id]:
            raise ValueError(f"{name}: the specification must assess the same wall in every case")
        observed = {type(facet).__name__: {"pass": bool(facet.status), "failures": [entry["reason"] for entry in facet.failures]}
                    for facet in spec.requirements}
        if set(observed) != set(cases.values()) - {None} or len(spec.requirements) != len(observed):
            raise ValueError(f"{name}: unexpected requirements")
        failed = sorted(key for key, result in observed.items() if not result["pass"])
        if spec.status != (failing_facet is None) or failed != ([failing_facet] if failing_facet else []):
            raise ValueError(f"{name}: did not produce the expected facet verdict: {observed}")
        records.append({"case": name, "ifc": artifact(filename), "wall": wall_id, "pass": spec.status, "facets": observed})
    report = {
        "format": "mutiny-formal-rich-ids/1", "item": 65, "tool": {"name": "IfcTester", "version": version("ifctester")},
        "ifcopenshell": ifcopenshell.version, "originalExport": artifact(source_copy), "ids": artifact(profile_copy), "cases": records,
        "scope": "One synthetic wall exchange profile. Types, material and classification are test-source overlays, not MutinyBIM export capabilities.",
    }
    report_path = output / "facets.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    evidence = {"format": "mutinybim-verification/v1", "sourceRevision": subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=Path(__file__).parent, encoding="utf-8").strip(), "checks": [{
            "item": 65, "id": "ids-wall-type-classification-material-property", "method": "fixture-validated", "outcome": "pass",
            "scope": report["scope"], "assumptions": ["One applicable IFC4X3_ADD2 wall per input, with all four requirements exercised separately."],
            "tool": report["tool"], "artifacts": [artifact(source_copy), artifact(profile_copy), artifact(report_path),
                                                  *(record["ifc"] for record in records)],
        }]}
    (output / "evidence.json").write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("One conforming wall and four one-facet failures verified against IDS 1.0")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native_wall_fixture", type=Path)
    parser.add_argument("new_output_directory", type=Path)
    args = parser.parse_args()
    if version("ifctester") != "0.9.0" or ifcopenshell.version != "0.9.0":
        parser.error("Expected IfcTester and IfcOpenShell 0.9.0")
    try:
        run(args.native_wall_fixture, args.new_output_directory)
    except (OSError, RuntimeError, TypeError, ValueError, subprocess.SubprocessError, ifcopenshell.Error, ids.IdsXmlValidationError) as err:
        print(f"IDS fixture verification failed: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
