// SPDX-License-Identifier: Apache-2.0

import { activeServiceRegistry, elementsOfKind, serviceById, spacesOfZone, type ElementId, type ModelState } from "@permitzip/bim-kernel";

/** Coverage of the encoded simulation input, not a result or a topology validation. */
export interface EpJsonHvacCoverage {
  readonly scope: { readonly kind: "model" } | { readonly kind: "level"; readonly levelId: ElementId };
  readonly emitted: {
    readonly idealZoneUnits: number;
    readonly airLoops: number;
    readonly plantLoops: number;
    readonly coils: number;
  };
  /** Registered mechanical systems; on a level only placed routes on that level count. */
  readonly nativeSystems: readonly {
    readonly systemId: ElementId;
    readonly systemKind: string;
    readonly domain: string;
    readonly segments: number;
    readonly fittings: number;
  }[];
  /** Explicit assignments serving spaces encoded in this exact input. Never an inferred duct path. */
  readonly nativeAssignments: readonly {
    readonly zoneId: ElementId;
    readonly equipmentId: ElementId;
    readonly spaceIds: readonly ElementId[];
  }[];
  readonly sourceIds: readonly ElementId[];
}

const byId = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

export function epJsonHvacCoverage(
  model: ModelState,
  epJson: Record<string, unknown>,
  compiledSpaces: ReadonlyMap<ElementId, string>,
  levelId?: ElementId,
): EpJsonHvacCoverage {
  const count = (value: unknown) => value && typeof value === "object" ? Object.keys(value).length : 0;
  const registry = activeServiceRegistry();
  const candidateSystems = elementsOfKind(model.elements, "mep_system").filter((system) =>
    serviceById(system.systemKind, registry)?.discipline === "mechanical",
  );
  const bySystem = new Map(candidateSystems.map((s) => [s.id, { systemId: s.id, systemKind: s.systemKind, domain: s.domain, segments: 0, fittings: 0 }]));
  const sourceIds = new Set<ElementId>();
  if (bySystem.size > 0) {
    for (const kind of ["run_segment", "run_fitting"] as const) {
      for (const run of elementsOfKind(model.elements, kind)) {
        const system = bySystem.get(run.systemId);
        if (!system || (levelId !== undefined && run.levelId !== levelId)) continue;
        if (kind === "run_segment") system.segments++;
        else system.fittings++;
        sourceIds.add(run.id);
      }
    }
  }
  const nativeSystems = [...bySystem.values()]
    .filter((s) => levelId === undefined || s.segments + s.fittings > 0)
    .sort((a, b) => byId(a.systemId, b.systemId));
  for (const s of nativeSystems) sourceIds.add(s.systemId);
  const nativeAssignments: EpJsonHvacCoverage["nativeAssignments"][number][] = [];
  for (const zone of elementsOfKind(model.elements, "zone")) {
    if ((zone.purpose !== "thermal" && zone.purpose !== "ventilation") || !zone.servedBy) continue;
    if (model.elements[zone.servedBy]?.kind !== "part") continue;
    const spaceIds = spacesOfZone(model.elements, zone.id).map((s) => s.id).filter((id) => compiledSpaces.has(id)).sort(byId);
    if (spaceIds.length === 0) continue;
    nativeAssignments.push({ zoneId: zone.id, equipmentId: zone.servedBy, spaceIds });
    sourceIds.add(zone.id);
    sourceIds.add(zone.servedBy);
  }
  return {
    scope: levelId === undefined ? { kind: "model" } : { kind: "level", levelId },
    emitted: {
      idealZoneUnits: count(epJson["ZoneHVAC:IdealLoadsAirSystem"]),
      airLoops: count(epJson.AirLoopHVAC),
      plantLoops: count(epJson.PlantLoop),
      coils: Object.entries(epJson).reduce((total, [type, rows]) => total + (type.startsWith("Coil:") ? count(rows) : 0), 0),
    },
    nativeSystems,
    nativeAssignments: nativeAssignments.sort((a, b) => byId(a.zoneId, b.zoneId)),
    sourceIds: [...sourceIds].sort(byId),
  };
}
