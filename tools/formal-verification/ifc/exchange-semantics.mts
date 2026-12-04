import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { ReadEntity, StepFile, StepToken } from "@permitzip/bim-ifc";
import { inspectIfcIntegrity } from "./check-integrity.mts";

export const PRODUCTS: ReadonlySet<string> = new Set(["IFCWALL", "IFCDOOR", "IFCWINDOW", "IFCSLAB"]);
export const ROOT_LABELS: ReadonlyMap<string, string> = new Map([
  ["IFCWALL", "IfcWall"], ["IFCDOOR", "IfcDoor"], ["IFCWINDOW", "IfcWindow"], ["IFCSLAB", "IfcSlab"],
]);

export function inspected(bytes: Uint8Array) {
  const result = inspectIfcIntegrity(bytes);
  if (!result.report.pass) throw new Error("Cannot compare IFC with invalid or duplicate GlobalIds or dangling references");
  return result;
}

export function string(t: StepToken | undefined): string {
  if (t?.kind !== "string") throw new Error("Expected IFC string");
  return t.value;
}

export function list(t: StepToken | undefined): readonly StepToken[] {
  if (t?.kind !== "list") throw new Error("Expected IFC list");
  return t.items;
}

export function ref(file: StepFile, token: StepToken | undefined, type?: string): ReadEntity {
  const out = token?.kind === "ref" ? file.entities.get(token.id) : undefined;
  if (!out || (type && out.type !== type)) throw new Error("Expected reference to " + (type ?? "an IFC entity"));
  return out;
}

export function guid(row: ReadEntity): string {
  return string(row.args[0]);
}

function tokenValue(token: StepToken | undefined): unknown {
  if (!token) throw new Error("Missing property value");
  switch (token.kind) {
    case "number": case "string": case "enum": return [token.kind, token.value];
    case "null": case "derived": return [token.kind];
    case "typed": return ["typed", token.type, tokenValue(token.value)];
    default: throw new Error("Unsupported scoped single-value property");
  }
}

function unit(file: StepFile, token: StepToken | undefined): unknown {
  if (token?.kind === "null") return null;
  const row = ref(file, token, "IFCSIUNIT");
  return row.args.map(tokenValue);
}

/**
 * Compare by authored occurrence identity and named facts, not serialized
 * instance handles. Relationship facts are endpoint edges, independent of
 * relationship identity. Unsupported property shapes do not become matches.
 */
export function projectSemantics(file: StepFile) {
  const facts = new Map<string, unknown>();
  const byId = new Map<number, string>();
  const openingEdges: [string, string][] = [];
  const fills: [string, string][] = [];
  const listedSets = new Map<number, ReadEntity[]>();
  const assignedTypes = new Set<number>();
  const skipped = { nonSingleProperties: 0, nonPropertyDefinitions: 0, inheritedTypeAssignments: 0 };

  function put(parts: string[], value: unknown) {
    const key = JSON.stringify(parts);
    if (facts.has(key)) throw new Error("Ambiguous duplicate IFC fact " + key);
    facts.set(key, value);
  }

  for (const row of file.entities.values()) {
    if (!PRODUCTS.has(row.type)) continue;
    const id = guid(row);
    byId.set(row.id, id);
    const predefinedAt = row.type === "IFCDOOR" || row.type === "IFCWINDOW" ? 10 : 8;
    put(["product", id], [row.type, tokenValue(row.args[2]), tokenValue(row.args[predefinedAt])]);
  }
  for (const row of file.entities.values()) {
    switch (row.type) {
      case "IFCRELDEFINESBYPROPERTIES": {
        const products = list(row.args[4]).map((a) => ref(file, a)).filter((r) => byId.has(r.id));
        if (!products.length) break;
        // A definition-set select is unsupported rather than parsed as one set.
        if (row.args[5]?.kind !== "ref") {
          skipped.nonPropertyDefinitions += products.length;
          break;
        }
        const set = ref(file, row.args[5]);
        for (const product of products) {
          const used = listedSets.get(product.id) ?? [];
          used.push(set);
          listedSets.set(product.id, used);
        }
        break;
      }
      case "IFCRELDEFINESBYTYPE":
        for (const a of list(row.args[4])) {
          const product = ref(file, a);
          if (byId.has(product.id)) assignedTypes.add(product.id);
        }
        break;
      case "IFCRELCONTAINEDINSPATIALSTRUCTURE": {
        const ids = list(row.args[4]).flatMap((a) => {
          const id = byId.get(ref(file, a).id);
          return id === undefined ? [] : [id];
        });
        if (!ids.length) break;
        const container = ref(file, row.args[5]);
        for (const id of ids) put(["containment", id, guid(container)], container.type);
        break;
      }
      case "IFCRELVOIDSELEMENT": {
        const host = ref(file, row.args[4]);
        const hostId = byId.get(host.id);
        if (hostId !== undefined) openingEdges.push([hostId, guid(ref(file, row.args[5], "IFCOPENINGELEMENT"))]);
        break;
      }
      case "IFCRELFILLSELEMENT": {
        const filler = ref(file, row.args[5]);
        const fillerId = byId.get(filler.id);
        if (fillerId !== undefined) fills.push([fillerId, guid(ref(file, row.args[4], "IFCOPENINGELEMENT"))]);
        break;
      }
    }
  }

  const hostsByOpening = new Map<string, string[]>();
  for (const [host, opening] of openingEdges) {
    const hosts = hostsByOpening.get(opening) ?? [];
    hosts.push(host);
    hostsByOpening.set(opening, hosts);
  }
  // An opening is a generated intermediate whose GlobalId may change on a
  // re-export. Keep the actual host–filler relationship, not its plumbing.
  // A fill with a non-scoped or missing host is not silently left unchecked.
  const counted = new Set<string>();
  for (const [filler, opening] of fills) {
    const hosts = hostsByOpening.get(opening) ?? [];
    if (!hosts.length) put(["fill-without-scoped-host", filler, opening], true);
    for (const host of hosts) {
      put(["hosted-filler", host, filler], true);
      counted.add(opening);
    }
  }
  for (const [host, opening] of openingEdges) {
    if (!counted.has(opening)) put(["unfilled-opening", host, opening], true);
  }
  skipped.inheritedTypeAssignments = assignedTypes.size;
  for (const [owner, sets] of listedSets) {
    for (const set of sets) {
      if (set.type !== "IFCPROPERTYSET") {
        skipped.nonPropertyDefinitions++;
        continue;
      }
      const setName = string(set.args[2]);
      for (const a of list(set.args[4])) {
        const prop = ref(file, a);
        if (prop.type !== "IFCPROPERTYSINGLEVALUE") {
          skipped.nonSingleProperties++;
          continue;
        }
        const propName = string(prop.args[0]);
        put(["property", byId.get(owner)!, setName, propName], [tokenValue(prop.args[2]), unit(file, prop.args[3])]);
      }
    }
  }
  return { facts, skipped, products: byId.size };
}

export function compareSemantics(left: Uint8Array, right: Uint8Array) {
  const a = inspected(left);
  const b = inspected(right);
  const source = projectSemantics(a.file);
  const result = projectSemantics(b.file);
  if (!source.products) throw new Error("No in-scope source products for IFC semantic comparison");
  const differences = [...new Set([...source.facts.keys(), ...result.facts.keys()])]
    .sort()
    .flatMap((key) => JSON.stringify(source.facts.get(key)) === JSON.stringify(result.facts.get(key)) ? [] : [{
      fact: JSON.parse(key) as string[],
      before: source.facts.get(key) ?? null,
      after: result.facts.get(key) ?? null,
    }]);
  return {
    format: "mutiny-formal-ifc-semantics/1",
    sourceSha256: a.report.ifcSha256,
    resultSha256: b.report.ifcSha256,
    sourceProducts: source.products,
    resultProducts: result.products,
    sourceFacts: source.facts.size,
    resultFacts: result.facts.size,
    skipped: { source: source.skipped, result: result.skipped },
    differences,
    inScopeEqual: differences.length === 0,
  };
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const paths = process.argv.slice(2);
    if (paths.length !== 2 || paths.some((path) => statSync(path).size > 32 * 1024 * 1024)) {
      throw new Error("Expected two IFC files, each at most 32 MiB");
    }
    const result = compareSemantics(readFileSync(paths[0]!), readFileSync(paths[1]!));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.inScopeEqual ? 0 : 1;
  } catch (error) {
    console.error("IFC semantic comparison could not run: " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 2;
  }
}
