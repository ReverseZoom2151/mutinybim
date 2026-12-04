import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportIfc, readStep, type ReadEntity } from "@permitzip/bim-ifc";
import { runExample } from "../../../packages/bim-mcp/src/examples.ts";
import { exportFixture } from "../ifc/fixture.mts";
import { exportGraph } from "./export-graph.mts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const checker = fileURLToPath(new URL("check-graph.py", import.meta.url));
const shapesPath = new URL("duct-network.ttl", import.meta.url);
const rdfPrefix = "urn:mutinybim:formal:ifc:";
const constraintPrefix = "http://www.w3.org/ns/shacl#";

async function run(python: string, output: string) {
  mkdirSync(output);
  const save = (path: string, text: string) => {
    writeFileSync(join(output, path), text, { encoding: "utf8", flag: "wx" });
    return { path, sha256: createHash("sha256").update(text).digest("hex") };
  };
  const script = readFileSync(join(repo, "packages/bim-script/examples/rooftop-unit.ts"), "utf8");
  const example = await runExample(script, { repoRoot: repo, modelId: "formal-rooftop" });
  const positive = exportIfc({ model: example.model, project: { id: "formal-network-shacl", name: "Synthetic network" },
    timeStamp: "2026-11-25T00:00:00Z" }).text;
  const file = readStep(positive);
  const byType = (type: string) => [...file.entities.values()].filter((entity) => entity.type === type);
  const ducts = byType("IFCDUCTSEGMENT");
  const equipment = byType("IFCUNITARYEQUIPMENT");
  assert.equal(ducts.length, 4);
  assert.equal(equipment.length, 1);
  const duct = ducts[0]!, unit = equipment[0]!;
  function members(rel: ReadEntity): number[] {
    const arg = rel.args[4];
    if (arg?.kind !== "list") return [];
    return arg.items.flatMap((member) => member.kind === "ref" ? [member.id] : []);
  }
  function ref(rel: ReadEntity, arg: number) {
    const value = rel.args[arg];
    return value?.kind === "ref" ? value.id : 0;
  }
  function relation(type: string, id: number, endpointType?: string, endpointArg = 5) {
    const matches = byType(type).filter((rel) => members(rel).includes(id) &&
      (endpointType === undefined || file.entities.get(ref(rel, endpointArg))?.type === endpointType));
    assert.equal(matches.length, 1, `expected exactly one fixture relationship ${type} to #${id}`);
    return matches[0]!;
  }
  function rewrite(rel: ReadEntity, mutate: (row: string) => string) {
    const altered = positive.replace(new RegExp(`^#${rel.id}=.*;`, "m"), mutate);
    assert.notEqual(altered, positive, `witness at #${rel.id} must change`);
    return altered;
  }
  function withoutDuct(rel: ReadEntity) {
    const ids = members(rel);
    const list = (values: number[]) => `(${values.map((id) => `#${id}`).join(",")})`;
    const kept = ids.filter((id) => id !== duct.id);
    assert(kept.length > 0);
    return rewrite(rel, (row) => row.replace(list(ids), list(kept)));
  }
  const containment = relation("IFCRELCONTAINEDINSPATIALSTRUCTURE", duct.id, "IFCBUILDINGSTOREY");
  const membership = relation("IFCRELASSIGNSTOGROUP", duct.id, "IFCDISTRIBUTIONSYSTEM", 6);
  const typing = relation("IFCRELDEFINESBYTYPE", unit.id, "IFCUNITARYEQUIPMENTTYPE");
  const wallType = byType("IFCWALLTYPE")[0];
  assert(wallType);
  const wrongType = rewrite(typing, (row) => row.replace(new RegExp(`,#${ref(typing, 5)}\\);$`), `,#${wallType.id});`));
  const cases = [
    { stem: "native-rooftop", text: positive, expected: [] },
    { stem: "duct-not-contained", text: withoutDuct(containment), expected: [["ContainedBy", "MinCount"]] },
    { stem: "unit-typed-as-wall", text: wrongType, expected: [["RequiredEquipmentType", "Class"]] },
    { stem: "duct-outside-distribution-system", text: withoutDuct(membership), expected: [["MemberOf", "MinCount"]] },
    { stem: "outside-profile", text: exportFixture().text, expected: [["NetworkDucts", "MinCount"], ["NetworkEquipment", "MinCount"]] },
  ];
  const artifacts = [save("duct-network.ttl", readFileSync(shapesPath, "utf8"))];
  let version = "";
  for (const { stem, text, expected } of cases) {
    artifacts.push(save(`${stem}.ifc`, text));
    const graph = save(`${stem}.nt`, exportGraph(Buffer.from(text), "network"));
    artifacts.push(graph);
    const proc = spawnSync(python, [checker, join(output, graph.path), "--profile", "network"], { encoding: "utf8", timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected.length > 0 ? 1 : 0, `${stem}: ${proc.stderr}\n${proc.stdout}`);
    const result = JSON.parse(proc.stdout) as { pass: boolean; graphSha256: string; tool: { version: string }; violations: { shape: string; constraint: string }[] };
    assert.equal(result.pass, expected.length === 0);
    assert.equal(result.graphSha256, graph.sha256);
    assert.deepEqual(result.violations.map(({ shape, constraint }) => `${shape} ${constraint}`).sort(),
      expected.map(([shape, constraint]) => `${rdfPrefix}${shape} ${constraintPrefix}${constraint}ConstraintComponent`).sort());
    version = result.tool.version;
    assert.equal(version, "0.40.2");
    artifacts.push(save(`${stem}.report.json`, JSON.stringify(result, null, 2) + "\n"));
  }
  save("evidence.json", JSON.stringify({
    format: "mutinybim-verification/v1",
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    checks: [{ item: 71, id: "shacl-duct-containment-typing-membership", method: "fixture-validated", outcome: "pass",
      scope: "A real IFC4X3_ADD2 rooftop-unit export and four rejected controls validate a named duct and unitary equipment graph profile.",
      assumptions: ["Checks storey containment for ducts and unitary equipment, unitary equipment typing, and one distribution system per duct. Other kinds, legitimate multi-system equipment, geometry and IFC schema validity are not checked by this profile."],
      tool: { name: "pySHACL", version }, artifacts }],
  }, null, 2) + "\n");
  console.log("Five network graph controls passed: real export plus four rejected nonconforming fixtures.");
}

const [, , python, output] = process.argv;
if (process.argv.length !== 4 || !python || !output) {
  console.error("Usage: node --import tsx network-fixtures.mts <python-with-pyshacl> <new-output-directory>");
  process.exitCode = 2;
} else {
  try { await run(python, output); } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
