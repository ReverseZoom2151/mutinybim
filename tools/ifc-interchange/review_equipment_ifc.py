"""Independently read the synthetic native equipment fixture, not a generic IFC validator."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.validate
from ifcopenshell.util import element, placement, shape, unit
import numpy as np

from review_services_site_ifc import Unverified, one, require, vector


DECK = "Synthetic equipment deck"
UPPER = "Synthetic equipment mezzanine"
# Type, frame, insertion, outward normal, connector width, and optional height.
DEVICES = {
    "SYN-RTU1": ("IfcUnitaryEquipment", "b08.air-source", DECK, [1, 1, 4.8], 1, 100, 50),
    "SYN-RTU2": ("IfcUnitaryEquipment", "b08.round-source", DECK, [8, 2, 4.8], 1, 100, None),
    "SYN-AT1": ("IfcAirTerminal", "b08.rect-terminal", DECK, [5, 1.06, 4.8], -1, 100, 50),
    "SYN-AT2": ("IfcAirTerminal", "b08.round-terminal", UPPER, [8, 2.06, 4.8], -1, 100, None),
}


def verify(file, schema, native_mesh):
    require(file.schema_identifier == schema, "wrong target schema")
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(file, logger, express_rules=True)
    require(not logger.statements, f"EXPRESS: {logger.statements[:3]}")
    ids = [row.GlobalId for row in file.by_type("IfcRoot")]
    require(len(ids) == len(set(ids)), "duplicate GlobalId")
    scale = unit.calculate_unit_scale(file)
    vector(scale, 0.001, "project length in mm")
    levels = {x.Name: x for x in file.by_type("IfcBuildingStorey")}
    require(set(levels) == {DECK, UPPER}, "two exact named storeys")
    for level, mm in ((DECK, 3200), (UPPER, 4500)):
        vector(placement.get_local_placement(levels[level].ObjectPlacement)[:3, 3], [0, 0, mm], "storey datum")
    products = {p.Tag: p for kind in ("IfcAirTerminal", "IfcUnitaryEquipment") for p in file.by_type(kind)}
    require(set(products) == set(DEVICES), "missing or extra modeled products")
    duct = one(file.by_type("IfcDuctSegment"), "native duct")
    products["route"] = duct

    nested = {r.RelatingObject.id(): r.RelatedObjects for r in file.by_type("IfcRelNests")}
    contain = {child.id(): rel.RelatingStructure for rel in file.by_type("IfcRelContainedInSpatialStructure") for child in rel.RelatedElements}
    require(len(nested) == 5 and len(file.by_type("IfcDistributionPort")) == 6, "exact port counts")
    owners = {}
    ports = {}
    for key, product in products.items():
        contained = contain[product.id()]
        require(contained.Name == (DEVICES[key][2] if key in DEVICES else DECK), "wrong containment storey")
        ends = nested[product.id()]
        require(len(ends) == (2 if key == "route" else 1), "wrong port nesting count")
        for port in ends:
            require(port.id() not in owners, "port nested twice")
            require(port.ObjectPlacement.PlacementRelTo == product.ObjectPlacement, "port not relative to its own host")
            owners[port.id()] = key if key != "route" else "route:" + port.Name
            ports[owners[port.id()]] = port

    reps = {}
    for key, (ifc_class, name, _, at, normal, width, height) in DEVICES.items():
        product = products[key]
        require(product.is_a() == ifc_class, "wrong equipment class")
        declared_type = element.get_type(product)
        require(declared_type is not None and declared_type.is_a() == ifc_class + "Type" and declared_type.Name == name, "wrong or missing IFC equipment type")
        matrix = placement.get_local_placement(product.ObjectPlacement)
        vector(matrix[:3, 3] * scale, at, f"{key} insertion")
        vector(matrix[:3, 0], [normal, 0, 0], f"{key} yaw")
        port = ports[key]
        xyz = placement.get_local_placement(port.ObjectPlacement)
        vector(xyz[:3, 3] * scale, np.add(at, [0, normal * .03, .02]), f"{key} mounted connector location")
        vector(xyz[:3, 2], [normal, 0, 0], f"{key} mounted connector exterior direction")
        require(port.FlowDirection == ("SOURCE" if normal == 1 else "SINK"), "wrong connector flow direction")
        require(port.PredefinedType == "DUCT" and port.SystemType == "AIRCONDITIONING", "wrong connector domain/service")
        pset = element.get_psets(port)["Pset_DistributionPortTypeDuct"]
        require(pset["NominalWidth"] == width and pset.get("NominalHeight") == height, "wrong duct opening shape or size")
        if height is not None:
            vector(xyz[:3, 0], [0, 0, 1], f"{key} mounted rectangular width direction")
        reps[key] = (at, normal)
    for name, point, sign in (("Start", [1, 1.03, 4.82], -1), ("End", [5, 1.03, 4.82], 1)):
        port = ports["route:" + name]
        vector(placement.get_local_placement(port.ObjectPlacement)[:3, 3] * scale, point, "duct geometry endpoint")
        vector(placement.get_local_placement(port.ObjectPlacement)[:3, 2], [sign, 0, 0], "duct port facing")
        pset = element.get_psets(port)["Pset_DistributionPortTypeDuct"]
        require(pset["NominalWidth"] == 100 and pset["NominalHeight"] == 50, "route opening size")
    expected = {frozenset(pair) for pair in (
        ("SYN-RTU1", "route:Start"), ("SYN-AT1", "route:End"), ("SYN-RTU2", "SYN-AT2"),
    )}
    links = file.by_type("IfcRelConnectsPorts")
    actual = {frozenset((owners[x.RelatingPort.id()], owners[x.RelatedPort.id()])) for x in links}
    require(actual == expected and len(links) == len(expected), "missing or extra native equipment links")
    for link in links:
        a, b = [placement.get_local_placement(p.ObjectPlacement) for p in (link.RelatingPort, link.RelatedPort)]
        vector(a[:3, 3], b[:3, 3], "linked port coincidence")
        vector(a[:3, 2], -b[:3, 2], "linked port opposition")
    group = one([rel for rel in file.by_type("IfcRelAssignsToGroup") if rel.RelatingGroup.is_a("IfcDistributionSystem")], "membership")
    require(group.RelatingGroup.is_a("IfcDistributionSystem") and group.RelatingGroup.PredefinedType == "AIRCONDITIONING",
            "wrong distribution system")
    require({x.id() for x in group.RelatedObjects} == {products[k].id() for k in ("SYN-RTU1", "SYN-AT1", "route")},
            "air system excludes or invents native product membership")

    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    boxes = {}
    for key, product in products.items():
        body = one(product.Representation.Representations, f"{key} body")
        expected_body = "SweptSolid" if key == "route" or not native_mesh else "Tessellation"
        require(body.RepresentationType == expected_body, f"{key} body type")
        mesh = ifcopenshell.geom.create_shape(settings, product)
        vertices = np.asarray(mesh.geometry.verts).reshape(-1, 3)
        lower, upper = vertices.min(axis=0), vertices.max(axis=0)
        if key == "route":
            vector(lower, [1, .98, 4.795], "duct mesh lower corner")
            vector(upper, [5, 1.08, 4.845], "duct mesh upper corner")
            vector(shape.get_volume(mesh.geometry), .02, "duct volume")
        else:
            at, normal = reps[key]
            if native_mesh:
                vector(lower, np.add(at, [-.3 if normal == 1 else 0, -.2, -.15]), "mounted body lower")
                vector(upper, np.add(at, [0 if normal == 1 else .3, .2, .15]), "mounted body upper")
            else:
                vector(lower, np.add(at, [-.15, -.2, 0]), "legacy fallback lower")
                vector(upper, np.add(at, [.15, .2, .3]), "legacy fallback upper")
            vector(shape.get_volume(mesh.geometry), .036, "equipment volume")
        boxes[key] = [lower.round(6).tolist(), upper.round(6).tolist()]
    return {"schema": schema, "products": {k: v.GlobalId for k, v in products.items()}, "ports": {k: v.GlobalId for k, v in ports.items()},
            "links": len(links), "geometry": "native mounted mesh" if native_mesh else "unchanged legacy box fallback", "boundsM": boxes}


def verified_path(path, schema, native_mesh):
    file = ifcopenshell.open(str(path))
    state = verify(file, schema, native_mesh)
    return file, {**state, "sha256": sha256(path.read_bytes()).hexdigest()}


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("--compare", type=Path, help="ordinary headless IFC4.3 output, including its legacy box fallback")
    parser.add_argument("--negative-controls", action="store_true")
    args = parser.parse_args()
    file, report = verified_path(args.target, "IFC4", True)
    result = {"ifcOpenShell": ifcopenshell.version, "target": report}
    if args.compare:
        _, comparison = verified_path(args.compare, "IFC4X3_ADD2", False)
        require(comparison["products"] == report["products"] and comparison["ports"] == report["ports"], "stable identities differ by target")
        result["comparison"] = comparison
    if args.negative_controls:
        rejected = []
        # Work only on independent in-memory copies. Each must still parse.
        for change in ("missing link", "wrong profile"):
            clone = ifcopenshell.file.from_string(file.to_string())
            if change == "missing link":
                clone.remove(clone.by_type("IfcRelConnectsPorts")[0])
            else:
                port_pset = next(p for p in clone.by_type("IfcPropertySet") if p.Name == "Pset_DistributionPortTypeDuct"
                                 and any(x.Name == "NominalHeight" for x in p.HasProperties))
                prop = next(x for x in port_pset.HasProperties if x.Name == "NominalHeight")
                prop.NominalValue = clone.create_entity("IfcPositiveLengthMeasure", 25)
            try:
                verify(clone, "IFC4", True)
            except Unverified as error:
                require(("links" if change == "missing link" else "size") in str(error), f"unexpected negative rejection: {error}")
                rejected.append(change)
        require(len(rejected) == 2, "independent checker accepted defective fixture evidence")
        result["negativeControlsRejected"] = rejected
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
