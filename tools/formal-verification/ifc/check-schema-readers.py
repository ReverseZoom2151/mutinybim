"""Independent IFC checks for the opt-in formal-verification fixture lane."""

import argparse
import json
import math
from pathlib import Path
import re
import sys

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.placement
import ifcopenshell.util.unit
import ifcopenshell.validate


VERSION = "0.9.0"


def schema_report(source):
    logger = ifcopenshell.validate.json_logger()
    # Pass the path rather than an already open file so parser diagnostics are kept.
    ifcopenshell.validate.validate(source, logger, express_rules=True)
    findings = [
        {key: re.sub(r"object at 0x[0-9a-fA-F]+", "object", str(row[key]))
         for key in ("type", "attribute", "message", "instance") if key in row}
        for row in logger.statements
    ]
    return {"schema": ifcopenshell.open(source).schema_identifier, "findings": findings}


def reader_report(source):
    model = ifcopenshell.open(source)
    scale = ifcopenshell.util.unit.calculate_unit_scale(model)
    if not math.isfinite(scale) or scale <= 0:
        raise ValueError("Missing or invalid length scale")
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    objects = []
    for kind in ("IfcDoor", "IfcWall"):
        for product in model.by_type(kind, include_subtypes=False):
            if not product.ObjectPlacement or not product.ObjectPlacement.is_a("IfcLocalPlacement"):
                raise ValueError(f"Unsupported placement on {product.GlobalId}")
            transform = ifcopenshell.util.placement.get_local_placement(product.ObjectPlacement)
            origin = [float(transform[i][3]) * scale for i in range(3)]
            axes = [[float(transform[row][column]) for row in range(3)] for column in range(3)]
            shape = ifcopenshell.geom.create_shape(settings, product)
            vertices = shape.geometry.verts  # world XYZ in metres
            coords = [vertices[i::3] for i in range(3)]
            if not all(coords) or not all(math.isfinite(n) for n in vertices):
                raise ValueError(f"No finite mesh for {product.GlobalId}")
            objects.append({
                "id": product.GlobalId, "kind": product.is_a().upper(), "originM": origin, "axes": axes,
                "minM": [min(axis) for axis in coords], "maxM": [max(axis) for axis in coords],
            })
    if not objects:
        raise ValueError("No supported wall or door specimens")
    return {"schema": model.schema_identifier, "lengthScaleM": scale, "objects": objects}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("schema", "readers"))
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    if ifcopenshell.version != VERSION:
        parser.error(f"Expected IfcOpenShell {VERSION}, found {ifcopenshell.version}")
    if not args.file.is_file():
        parser.error("The IFC input must be an existing file")
    try:
        report = schema_report(args.file) if args.mode == "schema" else reader_report(args.file)
        print(json.dumps({"tool": "IfcOpenShell", "version": ifcopenshell.version, **report}, allow_nan=False))
        return int(bool(report.get("findings")))
    except (ImportError, OSError, RuntimeError, TypeError, ValueError, ifcopenshell.Error) as err:
        print(f"IFC input could not be checked: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
