// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type MepSystem, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";
import { CIVIL_STORM_SERVICE } from "../../src/ids";
import { gradingSurfaceRecord, type GradingSurface, type SurfaceRole, type TinFace, type TinVertex } from "../../src/surfaces";
import { UTILITY_SERVICE } from "../../src/utility-catalog";

export function terrainGrid(n: number, role: SurfaceRole, raise = 0): GradingSurface {
  const points: TinVertex[] = [];
  const faces: TinFace[] = [];
  const row = n + 1;
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
    points.push({ id: String(y * row + x), easting: qty("length", x * 10, "m"),
      northing: qty("length", y * 10, "m"), elevation: qty("length", 10 + x * 0.02 + raise, "m") });
    if (x === n || y === n) continue;
    const a = y * row + x;
    faces.push({ a, b: a + 1, c: a + row + 1 }, { a, b: a + row + 1, c: a + row });
  }
  return { id: `work-${role}`, name: `Synthetic ${role}`, role, linearUnit: "m", sourceLinearUnit: "meter", points, faces };
}

export function broadTerrain(n: number, role: SurfaceRole): GradingSurface {
  const base = terrainGrid(1, role, role === "proposed" ? 0.25 : 0);
  return { ...base, faces: Array.from({ length: n }, () => ({ a: 0, b: 1, c: 3 })) };
}

const id = asElementId;
const base = { version: 1, authoredRev: {} };
const services = [UTILITY_SERVICE.water, UTILITY_SERVICE.sanitary, CIVIL_STORM_SERVICE] as const;
export function campusUtilities(rows: number, terrain: GradingSurface, shape: "spread" | "dense" | "long" = "spread"): ModelState {
  const elements: Record<string, BimElement> = {};
  const levelId = id("work-campus-level");
  elements[levelId] = { ...base, id: levelId, kind: "level", name: "Synthetic site", elevationMm: 0 };
  elements[terrain.id] = gradingSurfaceRecord(id(terrain.id), terrain, { levelId, levelName: "Synthetic site" });
  const systemIds = services.map((systemKind) => {
    const sys: MepSystem = { ...base, id: id(systemKind), kind: "mep_system", systemKind, name: systemKind, domain: "pipe" };
    elements[sys.id] = sys;
    return sys.id;
  });
  for (let i = 0; i < rows; i++) {
    const c = i % 3;
    const x = shape === "spread" ? 2_000 + (Math.floor(i / 3) % 12) * 40_000 : 1000;
    const y = shape === "spread" ? 2_000 + Math.floor(i / 36) * 24_000 : 1000;
    const z = 8000 - c * 1200;
    const span = shape === "long" ? 128_000_000 : 12_000;
    const segment: RunSegment = { ...base, id: id(`work-pipe-${i}`), kind: "run_segment", domain: "pipe",
      levelId, systemId: systemIds[c]!, size: { shape: "pipe", nominalMm: 101.6, material: "pvc" }, links: {}, branches: [], flow: 0,
      start: c === 0 ? { x, y: y + 5000, z } : { x: x + c * 4000, y, z },
      end: c === 0 ? { x: x + span, y: y + 5000, z } : { x: x + c * 4000, y: y + span, z },
    };
    elements[segment.id] = segment;
  }
  return { modelId: "work-campus", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements, connections: [] };
}
