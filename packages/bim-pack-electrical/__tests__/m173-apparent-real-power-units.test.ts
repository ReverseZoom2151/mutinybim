/**
 * @jest-environment node
 *
 * Catalogue contract: apparent power (VA, kVA) and real power (W, kW) are
 * different quantities. A part parameter named for one of them must carry a
 * unit of that kind, so a 187.5 kVA generator rating never reads as 187.5 kW.
 */
import { builtinPartTypes, paramUnitBinding, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { electricalStarterTypes } from "../src/library/electrical";
import { SYNTHETIC_DISTRIBUTION_TYPES } from "../src/connections/synthetic";

const APPARENT = new Set(["va", "kva", "load_va", "kva_rating"]);
const REAL = new Set(["w", "kw", "load_w", "kw_rating"]);

function expectedKind(p: ParamDef): "power_apparent" | "power_real" | null {
  if (APPARENT.has(p.name) || /apparent/i.test(p.label)) return "power_apparent";
  if (REAL.has(p.name)) return "power_real";
  return null;
}

function mismatches(label: string, def: PartTypeDefinition): string[] {
  const out: string[] = [];
  for (const p of [...def.typeParams, ...def.instanceParams]) {
    const want = expectedKind(p);
    if (want === null || p.kind !== "number") continue;
    const got = paramUnitBinding(p.unit)?.kind ?? "none";
    if (got !== want) out.push(`${label} ${p.name} (${p.label}): unit ${p.unit ?? "none"} is ${got}, expected ${want}`);
  }
  return out;
}

describe("apparent and real power stay apart in the catalogue", () => {
  it("the starter electrical library names each power parameter in a unit of its own kind", () => {
    const problems = electricalStarterTypes("test").flatMap((e) => mismatches(e.id, e.definition));
    expect(problems).toEqual([]);
  });

  it("the synthetic distribution types do too", () => {
    const problems = Object.entries(SYNTHETIC_DISTRIBUTION_TYPES).flatMap(([key, def]) => mismatches(key, def));
    expect(problems).toEqual([]);
  });

  it("every registered built-in part type does too", () => {
    const problems = builtinPartTypes().flatMap((e) => mismatches(e.id, e.definition));
    expect(problems).toEqual([]);
  });

  it("the generator keeps its real and apparent ratings as two quantities", () => {
    const gen = electricalStarterTypes("test").find((e) => e.id === "builtin:generator-150kw-480@1");
    const byName = new Map(gen?.definition.typeParams.map((p) => [p.name, p]));
    expect(paramUnitBinding(byName.get("kw")?.unit)).toEqual({ kind: "power_real", unit: "kW" });
    expect(paramUnitBinding(byName.get("kva")?.unit)).toEqual({ kind: "power_apparent", unit: "kVA" });
  });
});
