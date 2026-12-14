import { z } from "zod";

// Match the construction layer limit of the energy writer. Positive thickness
// also excludes membranes that cannot be represented by this design path.
const key = z.string().regex(/^[a-z][a-z0-9._-]{0,47}$/);
const label = z.string().trim().min(1).max(120);
export const assemblyShape = {
  materials: z.array(z.strictObject({
    id: key,
    name: label,
    thermalConductivityWPerMK: z.number().finite().positive(),
    source: z.string().trim().min(1).max(400),
  })).min(1).max(10),
  layers: z.array(z.strictObject({
    materialId: key,
    thicknessMm: z.number().finite().min(1).max(10_000),
    function: label.optional(),
  })).min(1).max(10),
};

export function validAssembly(a: z.infer<typeof raw>) {
  const keys = new Map(a.materials.map(m => [m.id, m]));
  const total = a.layers.reduce((n, l) => n + l.thicknessMm, 0);
  // A retyped wall or slab is drawn to the nearest tenth of a millimetre.
  return Math.abs(Math.round(total * 10) - total * 10) < 1e-7 && keys.size === a.materials.length &&
    a.layers.every(l => {
      const m = keys.get(l.materialId);
      return m && Number.isFinite(l.thicknessMm / m.thermalConductivityWPerMK);
    }) &&
    total <= 10_000;
}
const raw = z.strictObject(assemblyShape);
export const assemblyInput = raw.refine(validAssembly, "Use distinct materials, reference each layer by material id and keep total thickness within 10000 mm on a 0.1 mm increment.");
export const storedAssembly = z.object({ ...assemblyShape, id: key, name: label }).refine(validAssembly);
