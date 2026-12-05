"""Read the named synthetic DXF and saved native model independently.

This is a very small oracle for the documented synthetic inputs, not a second
general-purpose DXF reader. No Mutiny transforms or geometry libraries are used.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import math


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_fixture(path):
    tokens = path.read_text().splitlines()
    require(len(tokens) % 2 == 0, "DXF pair framing")
    pairs = list(zip(tokens[::2], tokens[1::2]))
    pos = pairs.index(("9", "$INSUNITS"))
    require(pairs[pos + 1] == ("70", "5"), "expected declared centimetres")
    features = {}
    for i, (code, entity) in enumerate(pairs):
        if code != "0" or entity not in ("LINE", "LWPOLYLINE"):
            continue
        end = next(j for j in range(i + 1, len(pairs)) if pairs[j][0] == "0")
        row = pairs[i + 1:end]
        handle = next(val for group, val in row if group == "5")
        if entity == "LINE":
            vals = dict(row)
            points = [(int(vals["10"]), int(vals["20"])), (int(vals["11"]), int(vals["21"]))]
        else:
            require(dict(row)["70"] == "1", "slab loop is not closed")
            points = list(zip([int(val) for group, val in row if group == "10"], [int(val) for group, val in row if group == "20"]))
        features[handle] = points
    return features


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    folder = parser.parse_args().directory
    drawing = folder / "drawing.dxf"
    state = json.loads((folder / "project.cad.json").read_text())
    saved = json.loads((folder / "native.model.json").read_text())
    require(saved == state["model"], "the model export is not the approved native head")
    approval, = state["nativeApprovals"]
    require(approval["source"]["source"]["digest"] == "sha256:" + sha256(drawing.read_bytes()).hexdigest(), "approval does not pin these drawing bytes")
    features = read_fixture(drawing)
    found = {row["localKey"]: saved["elements"][row["elementId"]] for row in approval["created"]}
    expected = {"handle:A1", "handle:B1"}
    extended = "C2" in features
    if extended:
        expected.update({"handle:C2", "handle:D4", "handle:E1", "handle:F2", "handle:F3"})
    require(set(found) == expected, "the native selection includes different features")
    require("A2" in features, "fixture did not contain unmapped linework")
    base = json.loads((folder / "base.model.json").read_text())
    require(all(saved["elements"].get(k) == v for k, v in base["elements"].items()), "an earlier native record changed")
    require(saved["connections"] == base["connections"] and saved["settings"] == base["settings"], "existing relations or settings changed")
    require(len(saved["elements"]) == len(base["elements"]) + len(found) + 1, "unexpected separately created geometry")
    require(saved["elements"]["upper"]["elevationMm"] == 3200, "unexpected accepted level")
    require(saved["elements"]["reviewed-drawing"]["kind"] == "drawing_underlay", "the retained drawing was replaced")

    # Exact independent quarter turn: rotate the offset in cm, then convert to mm.
    def xy(source):
        x, y = source
        return {"x": 1000 - 10 * (y - 20), "y": 2000 + 10 * (x - 10)}

    start, end = [xy(p) for p in features["A1"]]
    wall = found["handle:A1"]
    require(wall["kind"] == "wall" and wall["start"] == start and wall["end"] == end, "native wall does not follow the exact source line")
    require(wall["thickness"] == 20 * 10 and wall["height"] == 3 * 1000, "native wall dimensions changed")
    slab = found["handle:B1"]
    outline = [xy(p) for p in features["B1"]]
    require(slab["kind"] == "slab" and slab["outline"] == outline and slab["thickness"] == 150, "native slab differs from the accepted outline or thickness")
    require(wall["placement"]["levelId"] == slab["placement"]["levelId"] == "upper", "geometry landed on another storey")
    area = abs(sum(a["x"] * b["y"] - b["x"] * a["y"] for a, b in zip(outline, outline[1:] + outline[:1]))) / 2
    extra = {}
    if extended:
        grid, beam, equipment, duct, pipe = [found["handle:" + key] for key in ("C2", "D4", "E1", "F2", "F3")]
        gs, ge = [xy(p) for p in features["C2"]]
        require(grid["kind"] == "grid" and grid["label"] == "22" and (grid["start"], grid["end"]) == (gs, ge), "grid differs from the labeled DXF path")
        bs, be = [xy(p) for p in features["D4"]]
        require(beam["kind"] == "beam" and (beam["start"], beam["end"]) == (bs, be), "beam path differs")
        require(beam["typeId"] == "review-frame" and beam["sectionName"] == "W12X26", "native frame section differs")
        require(beam["placement"]["startOffsetMm"] == beam["placement"]["endOffsetMm"] == 15 * 10, "frame top offset differs")
        require(saved["elements"][beam["typeId"]]["values"]["struct.grade"] == "A992", "stored beam grade did not survive")
        point, aim = [xy(p) for p in features["E1"]]
        yaw = math.degrees(math.atan2(aim["y"] - point["y"], aim["x"] - point["x"]))
        require(equipment["kind"] == "part" and equipment["position"] == point and equipment["rotationDeg"] == yaw, "equipment pose differs")
        require(equipment["typeId"] == "review-equipment" and equipment["offsetMm"] == 250 and not equipment.get("links"), "equipment was joined or moved")
        for run, handle, system, off, size in [
            (duct, "F2", "review-supply", 900, {"shape": "rect", "width": 250, "height": 150}),
            (pipe, "F3", "review-water", 800, {"shape": "pipe", "nominalMm": 25.4, "material": "copper"}),
        ]:
            rs, re = [{**xy(p), "z": off} for p in features[handle]]
            require(run["kind"] == "run_segment" and (run["start"], run["end"]) == (rs, re), "native route centreline differs")
            require(run["size"] == size and run["systemId"] == system and run["levelId"] == "upper", "native route size or system differs")
            require(not run["links"] and not run["branches"] and not run.get("insulation"), "unreviewed route properties or connections were added")
        extra = {"gridLengthMm": math.dist(list(gs.values()), list(ge.values())), "equipmentYawDeg": yaw, "frameTopOffsetMm": 150,
                 "unjoinedRouteCount": 2, "nativePipeMaterial": "copper"}
    print(json.dumps({
        "wallEndpointsMm": [start, end], "wallLengthMm": math.dist(list(start.values()), list(end.values())), "slabAreaM2": area / 1e6,
        "slabThicknessMm": 150, "levelElevationMm": 3200, "sourceSha256": approval["source"]["source"]["digest"],
        "approvedElements": len(found), "unmappedAnnotationCreated": False, **extra,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
