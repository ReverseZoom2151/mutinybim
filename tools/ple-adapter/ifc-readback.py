# SPDX-License-Identifier: Apache-2.0
"""Optional independent IFC checks inside the evaluator task, not the relay."""
import math

IFC_RELATIONS = {
    'IfcRelConnectsPorts': ('RelatingPort', 'RelatedPort'),
    'IfcRelNests': ('RelatingObject', 'RelatedObjects'),
    'IfcRelAggregates': ('RelatingObject', 'RelatedObjects'),
    'IfcRelContainedInSpatialStructure': ('RelatingStructure', 'RelatedElements'),
    'IfcRelVoidsElement': ('RelatingBuildingElement', 'RelatedOpeningElement'),
    'IfcRelFillsElement': ('RelatingOpeningElement', 'RelatedBuildingElement'),
}


def readable_guid(guid):
    return isinstance(guid, str) and re.fullmatch(r'[0-3][0-9A-Za-z_$]{21}', guid)


def finite_number(n):
    return type(n) in (float, int) and math.isfinite(n)


def vector(value):
    return isinstance(value, list) and len(value) == 3 and all(finite_number(n) for n in value)


def close_vector(actual, expected, tolerance):
    return len(actual) == len(expected) and all(abs(a - b) <= tolerance for a, b in zip(actual, expected))


def roots_count(rows):
    guids = [row.GlobalId for row in rows]
    return len(guids) - len(set(guids))


def ifc_readback(path, schema, expectation):
    try:
        import ifcopenshell
        import ifcopenshell.geom
        import ifcopenshell.util.placement
        import ifcopenshell.util.unit
    except (ImportError, OSError):
        return {'ok': False, 'available': False, 'error': 'This task has no usable IfcOpenShell reader. Structural verification is not independent IFC readback.'}
    checks = []

    def checked(name, ok, **facts):
        checks.append({'check': name, 'ok': bool(ok), **facts})

    def read_rows(kind):
        try:
            return model.by_type(kind)
        except RuntimeError as err:
            raise ValueError(f'{kind} is not a class in the reopened schema.') from err

    model = ifcopenshell.open(str(path))
    actual_schema = model.schema_identifier
    checked('reopened_schema', actual_schema == schema, expected=schema, actual=actual_schema)
    projects = read_rows('IfcProject')
    checked('project_present', len(projects) == 1, expected=1, actual=len(projects))
    roots = read_rows('IfcRoot')
    duplicate_count = roots_count(roots)
    invalid_count = sum(not bool(readable_guid(obj.GlobalId)) for obj in roots)
    checked('unique_global_ids', duplicate_count == 0 and invalid_count == 0, duplicates=duplicate_count, invalid=invalid_count)
    metres = ifcopenshell.util.unit.calculate_unit_scale(model)
    length_units = [
        unit for project in projects if project.UnitsInContext
        for unit in project.UnitsInContext.Units if getattr(unit, 'UnitType', None) == 'LENGTHUNIT'
    ]
    resolved_units = len(length_units) == 1 and finite_number(metres) and metres > 0
    if 'unitMetres' in expectation:
        expected = expectation['unitMetres']
        if not finite_number(expected) or expected <= 0:
            raise ValueError('The expected metre scale is a positive number.')
        checked('declared_length_unit', resolved_units and math.isclose(metres, expected, rel_tol=1e-10),
                expected=expected, actual=metres if resolved_units else None)

    geometry = ifcopenshell.geom.settings()
    geometry.set('use-world-coords', True)
    geometry.set('convert-back-units', False)
    for spec in expectation.get('objects', []):
        kind = spec['entity']
        if not isinstance(kind, str) or not re.fullmatch(r'Ifc[A-Za-z0-9]{1,63}', kind):
            raise ValueError('Choose an exact IFC entity name.')
        guid = spec.get('globalId')
        name = spec.get('name')
        if guid is not None and not readable_guid(guid):
            raise ValueError('An IFC GlobalId is the full 22-character id.')
        if name is not None and (not isinstance(name, str) or not 1 <= len(name) <= 180):
            raise ValueError('Choose one bounded, exact IFC object name.')
        subset = [obj for obj in read_rows(kind)
                  if (guid is None or getattr(obj, 'GlobalId', None) == guid)
                  and (name is None or getattr(obj, 'Name', None) == name)]
        expected_count = spec.get('count', 1)
        if type(expected_count) is not int or not 0 <= expected_count <= 100_000:
            raise ValueError('Expected count must be an integer from 0 to 100000.')
        match = {**({'globalId': guid} if guid else {}), **({'name': name} if name else {})}
        checked('objects', len(subset) == expected_count, entity=kind, selection=match,
                expected=expected_count, actual=len(subset))
        origin = spec.get('originMm')
        bounds = spec.get('boundsMm')
        if origin is None and bounds is None:
            continue
        if (guid is None and name is None) or expected_count != 1:
            raise ValueError('Specify one exact name or GlobalId for placement or bounds checks.')
        if origin is not None and not vector(origin):
            raise ValueError('Placement uses three project-coordinate components in millimetres.')
        if bounds is not None and (not isinstance(bounds, list) or len(bounds) != 2 or not all(vector(a) for a in bounds)
                                   or not all(a <= b for a, b in zip(bounds[0], bounds[1]))):
            raise ValueError('Bounds use ordered min/max project coordinates in millimetres.')
        tolerance = spec.get('toleranceMm', 0.1)
        if not finite_number(tolerance) or not 0 < tolerance <= 1000:
            raise ValueError('Geometry tolerance is greater than 0 mm and at most 1000 mm.')
        if len(subset) != 1 or not resolved_units:
            checked('object_geometry', False, entity=kind, selection=match, evidence='Object is missing, ambiguous, or lacks a resolved length unit.')
            continue
        obj = subset[0]
        if origin is not None:
            placement = getattr(obj, 'ObjectPlacement', None)
            actual = None
            if placement is not None and placement.is_a('IfcLocalPlacement'):
                actual = [float(x) * metres * 1000 for x in ifcopenshell.util.placement.get_local_placement(placement)[:3, 3]]
            checked('local_placement_mm', actual is not None and close_vector(actual, origin, tolerance),
                    entity=kind, selection=match, expected=origin, actual=actual, toleranceMm=tolerance)
        if bounds is not None:
            actual = None
            try:
                body = ifcopenshell.geom.create_shape(geometry, obj)
                vertices = tuple(body.geometry.verts)
                if vertices and all(finite_number(x) for x in vertices):
                    actual = [[fn(vertices[i::3]) * 1000 for i in range(3)] for fn in (min, max)]
            except (RuntimeError, ValueError, AttributeError):
                pass
            checked('mesh_bounds_mm', actual is not None and all(close_vector(a, b, tolerance) for a, b in zip(actual, bounds)),
                    entity=kind, selection=match, expected=bounds, actual=actual, toleranceMm=tolerance)

    for spec in expectation.get('relations', []):
        relation, left, right = spec['entity'], spec['from'], spec['to']
        if relation not in IFC_RELATIONS or not readable_guid(left) or not readable_guid(right):
            raise ValueError('Choose a supported IFC relation and two exact GlobalIds.')
        a_field, b_field = IFC_RELATIONS[relation]
        count = 0
        for rel in read_rows(relation):
            left_id = getattr(getattr(rel, a_field), 'GlobalId', None)
            end = getattr(rel, b_field)
            rights = {getattr(item, 'GlobalId', None) for item in (end if isinstance(end, tuple) else (end,))}
            if (left_id == left and right in rights) or (relation == 'IfcRelConnectsPorts' and left_id == right and left in rights):
                count += 1
        checked('relationship', count == 1, entity=relation, start=left, end=right, matches=count)

    if expectation.get('validateSchema') or expectation.get('expressRules'):
        express = expectation.get('expressRules') is True
        label = 'ifc_express_validation' if express else 'ifc_schema_validation'
        try:
            import ifcopenshell.validate
            logger = ifcopenshell.validate.json_logger()
            ifcopenshell.validate.validate(model, logger, express_rules=express)
        except (ImportError, OSError):
            checked(label, False, available=False, evidence='The installed reader lacks the requested validation dependencies.')
        else:
            checked(label, not logger.statements, issues=len(logger.statements),
                    samples=[str(row.get('message', 'IFC constraint not satisfied.'))[:180] for row in logger.statements[:3]])

    return {'ok': all(row['ok'] for row in checks), 'available': True, 'reader': 'IfcOpenShell',
            'readerVersion': ifcopenshell.version, 'checks': checks,
            'scope': 'Declared checks only. Coordinates are project-world, not transformed by the IFC map conversion. Bounds do not prove shape equivalence.'}
