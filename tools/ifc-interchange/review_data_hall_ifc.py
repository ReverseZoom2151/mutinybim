"""Independent schema, geometry and port proof for the synthetic data-hall layout."""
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

# Author's coordinates and dimensions. No input from the writer's receipt.
EXPECTED = {
    "Data cable tray": ("electrical.data_tray", "DATA", "IfcCableCarrierSegment", "CABLETRAYSEGMENT",
                       "IfcCableCarrierFitting", "BEND", "CABLECARRIER", 40, .4572, .1016, .002),
    "Busway coordination envelope": ("electrical.busway_path", "ELECTRICAL", "IfcCableSegment", "BUSBARSEGMENT",
                                    "IfcCableFitting", "USERDEFINED", "CABLE", 56, .2032, .127, None),
    "Cooling supply": ("chilled_water_supply", "CHILLEDWATER", "IfcPipeSegment", None,
                      "IfcPipeFitting", "BEND", "PIPE", 8, None, None, None),
    "Cooling return": ("chilled_water_return", "CHILLEDWATER", "IfcPipeSegment", None,
                      "IfcPipeFitting", "BEND", "PIPE", 24, None, None, None),
}


def verify(file, schema):
    require(file.schema_identifier == schema, "wrong target schema")
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(file, logger, express_rules=True)
    require(not logger.statements, f"EXPRESS: {logger.statements[:3]}")
    ids = [row.GlobalId for row in file.by_type("IfcRoot")]
    require(len(ids) == len(set(ids)), "duplicate GlobalId")
    scale = unit.calculate_unit_scale(file)
    vector(scale, .001, "project unit")
    level = one(file.by_type("IfcBuildingStorey"), "source storey")
    vector(placement.get_local_placement(level.ObjectPlacement)[:3, 3], [0, 0, 0], "storey location")
    nets = {q.RelatingGroup.Name: q for q in file.by_type("IfcRelAssignsToGroup") if q.RelatingGroup.is_a("IfcDistributionSystem")}
    require(set(nets) == set(EXPECTED), "four distinct assigned systems")
    nested = {q.RelatingObject.id(): q.RelatedObjects for q in file.by_type("IfcRelNests")}
    contain = {child.id(): q.RelatingStructure for q in file.by_type("IfcRelContainedInSpatialStructure") for child in q.RelatedElements}
    require(len(nested) == 12 and len(file.by_type("IfcDistributionPort")) == 24, "exact port counts")
    config = ifcopenshell.geom.settings()
    config.set("use-world-coords", True)
    port_map = {}
    report = {}
    for name, (kind, system_type, seg_class, seg_type, elbow_class, elbow_type, port_type, feet, width, height, wall) in EXPECTED.items():
        group = nets[name]
        system = group.RelatingGroup
        require(system.PredefinedType == system_type and element.get_psets(system)["MutinyBIM_System"]["Kind"] == kind, "native system identity or enum")
        require(len(group.RelatedObjects) == 3, "missing or extra system members")
        station_y = feet * .3048
        station_z = 11 * .3048
        setback = width / 2 if width else 0
        start = (18.288, station_y, station_z)
        cut_a = (24.384 - setback, station_y, station_z)
        cut_b = (24.384, station_y + setback, station_z)
        end = (24.384, station_y + 12 * .3048, station_z)
        required_segments = {tuple(tuple(np.round(p, 6)) for p in (start, cut_a)),
                             tuple(tuple(np.round(p, 6)) for p in (cut_b, end))}
        products = []
        used_ports = []
        volumes = []
        for member in group.RelatedObjects:
            require(contain.get(member.id()) == level, "pathway outside the source storey")
            ends = nested[member.id()]
            require(len(ends) == 2, "pathway needs two nested ports")
            for port in ends:
                require(port.id() not in port_map, "port nested twice")
                require(port.PredefinedType == port_type and port.SystemType == system_type, "wrong port type")
                require(port.ObjectPlacement.PlacementRelTo == member.ObjectPlacement, "wrong port parent frame")
                port_map[port.id()] = (name, member.id())
                used_ports.append(port.GlobalId)
                if width and schema == "IFC4":
                    profile = element.get_psets(port)["MutinyBIM_PortProfile"]
                    vector([profile["Width"], profile["Height"]], [width / scale, height / scale], "port cross-section")
                    require(profile.get("OpenWallThickness") == (wall / scale if wall is not None else None), "port wall thickness")
            corners = tuple(sorted(tuple(np.round(placement.get_local_placement(p.ObjectPlacement)[:3, 3] * scale, 6)) for p in ends))
            representation = one(member.Representation.Representations, f"{name} body")
            geometry = one(representation.Items, f"{name} shape")
            mesh = ifcopenshell.geom.create_shape(config, member)
            vertices = np.asarray(mesh.geometry.verts).reshape(-1, 3)
            require(len(vertices) > 3 and np.isfinite(vertices).all(), "empty or invalid shape")
            products.append(member.GlobalId)
            if member.is_a() == seg_class:
                require(member.PredefinedType == seg_type and corners in required_segments, "wrong segment class/domain or cut faces")
                required_segments.remove(corners)
                require(geometry.is_a("IfcExtrudedAreaSolid"), "missing segment sweep")
                length = np.linalg.norm(np.subtract(*corners))
                vector(geometry.Depth * scale, length, "cut-to-cut length")
                span = vertices.max(axis=0) - vertices.min(axis=0)
                if width:
                    vector(sorted(span), sorted((length, width, height)), "mesh follows declared width and height")
                    if wall:
                        profile = geometry.SweptArea
                        require(profile.is_a("IfcArbitraryClosedProfileDef") and len(profile.OuterCurve.Points) == 9, "tray lost its open U section")
                        area = width * height - (width - 2 * wall) * (height - wall)
                    else:
                        profile = geometry.SweptArea
                        require(profile.is_a("IfcRectangleProfileDef"), "busway lost the enclosed envelope")
                        area = width * height
                    volume = shape.get_volume(mesh.geometry)
                    vector(volume, length * area, "independently tessellated section volume")
                    volumes.append(round(volume, 9))
                else:
                    vector(geometry.SweptArea.Radius * 2 * scale, .060325, "two-inch steel pipe outside diameter")
                    require(element.get_psets(member)["Pset_PipeSegmentTypeCommon"]["NominalDiameter"] == 50.8, "pipe nominal diameter")
                    require(element.get_material(member) is not None, "pipe material link")
            else:
                require(member.is_a() == elbow_class and member.PredefinedType == elbow_type, "wrong bend class")
                if name == "Busway coordination envelope":
                    require(member.ObjectType == "Busway bend coordination envelope", "busway must not imply a rated fitting")
                require(geometry.is_a("IfcTriangulatedFaceSet") and geometry.Closed is False, "bend is not the native open mesh")
                vector(corners, [cut_a, cut_b], "bend cut faces")
        require(not required_segments, "unverified native segments")
        report[name] = {"members": sorted(products), "ports": sorted(used_ports), "segmentVolumesM3": sorted(volumes)}
    links = file.by_type("IfcRelConnectsPorts")
    require(len(links) == 8, "missing or extra links")
    paired = set()
    for link in links:
        a, b = link.RelatingPort, link.RelatedPort
        require(a.id() not in paired and b.id() not in paired, "port reused by multiple joints")
        paired.update((a.id(), b.id()))
        group_a, owner_a = port_map[a.id()]
        group_b, owner_b = port_map[b.id()]
        require(group_a == group_b and owner_a != owner_b, "stolen connection from another path")
        mat_a, mat_b = [placement.get_local_placement(p.ObjectPlacement) for p in (a, b)]
        vector(mat_a[:3, 3], mat_b[:3, 3], "linked cut face coincidence")
        vector(mat_a[:3, 2], -mat_b[:3, 2], "linked cut face normal")
    return {"schema":schema, "links": len(links), "paths": report}


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--negative-controls", action="store_true")
    args = parser.parse_args()
    file = ifcopenshell.open(str(args.target))
    report = {"ifcOpenShell": ifcopenshell.version,
              "target": {**verify(file, "IFC4"), "sha256": sha256(args.target.read_bytes()).hexdigest()}}
    if args.compare:
        compare = verify(ifcopenshell.open(str(args.compare)), "IFC4X3_ADD2")
        require(compare["paths"] == report["target"]["paths"], "schema changes pathway IDs, joints or geometry")
        report["comparison"] = {**compare, "sha256": sha256(args.compare.read_bytes()).hexdigest()}
    if args.negative_controls:
        rejected = []
        for change in ("dropped port link", "tray reclassified"):
            copy = ifcopenshell.file.from_string(file.to_string())
            if change == "dropped port link":
                copy.remove(copy.by_type("IfcRelConnectsPorts")[0])
            else:
                copy.by_type("IfcCableCarrierSegment")[0].PredefinedType = "CABLETRUNKINGSEGMENT"
            try:
                verify(copy, "IFC4")
            except Unverified as error:
                require(("links" if change == "dropped port link" else "segment class") in str(error), f"unexpected negative rejection: {error}")
                rejected.append(change)
        require(len(rejected) == 2, "independent checker accepted defective profile evidence")
        report["negativeControlsRejected"] = rejected
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
