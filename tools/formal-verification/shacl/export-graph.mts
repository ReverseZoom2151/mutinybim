import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isIfcGuid, readStep, type StepToken } from "@permitzip/bim-ifc";

const RDF_TYPE = "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>";
const ns = (name: string) => `<urn:mutinybim:formal:ifc:${name}>`;
const kinds = new Map([
  ["IFCWALL", "Wall"], ["IFCDOOR", "Filler"], ["IFCWINDOW", "Filler"], ["IFCOPENINGELEMENT", "Opening"],
  ["IFCRELFILLSELEMENT", "Fill"], ["IFCRELVOIDSELEMENT", "Void"],
]);
const networkKinds = new Map([
  ["IFCDUCTSEGMENT", "Duct"], ["IFCUNITARYEQUIPMENT", "Equipment"], ["IFCUNITARYEQUIPMENTTYPE", "EquipmentType"],
  ["IFCBUILDINGSTOREY", "Storey"], ["IFCDISTRIBUTIONSYSTEM", "DistributionSystem"],
  ["IFCRELCONTAINEDINSPATIALSTRUCTURE", "Containment"], ["IFCRELDEFINESBYTYPE", "Typing"],
  ["IFCRELASSIGNSTOGROUP", "Membership"],
]);
type Profile = "wall-hosted" | "network";

/** Project only the STEP identity and relations tested by the bundled shape graph. */
export function exportGraph(bytes: Buffer, profile: Profile = "wall-hosted"): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = readStep(bytes.toString("utf8"));
  if (file.schemas.length !== 1 || file.schemas[0] !== "IFC4X3_ADD2") throw new Error("Only IFC4X3_ADD2 is supported");
  function node(id: number) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("IFC STEP identity is outside the supported integer range");
    return ns(`file:${sha256}:step:${id}`);
  }
  const lines: string[] = [];
  function triple(s: string, p: string, o: string) { lines.push(`${s} ${p} ${o} .`); }
  const delivery = ns("delivery");
  triple(delivery, ns("ifcSha256"), JSON.stringify(sha256));
  function link(s: string, p: string, token: StepToken | undefined) {
    if (token?.kind === "ref") triple(s, ns(p), node(token.id));
  }
  function members(s: string, p: string, token: StepToken | undefined) {
    if (token?.kind === "list") for (const member of token.items) link(s, p, member);
  }
  for (const entity of file.entities.values()) {
    const kind = (profile === "network" ? networkKinds : kinds).get(entity.type);
    if (!kind) continue;
    if (kind === "Membership") {
      const target = entity.args[6];
      if (target?.kind !== "ref" || file.entities.get(target.id)?.type !== "IFCDISTRIBUTIONSYSTEM") continue;
    }
    const here = node(entity.id);
    triple(here, RDF_TYPE, ns(kind));
    const guid = entity.args[0];
    if (guid?.kind === "string" && isIfcGuid(guid.value)) triple(here, ns("globalId"), JSON.stringify(guid.value));
    if (kind === "Filler") triple(delivery, ns("filler"), here);
    if (kind === "Fill") {
      link(here, "opening", entity.args[4]);
      link(here, "filling", entity.args[5]);
    }
    if (kind === "Void") {
      link(here, "host", entity.args[4]);
      link(here, "void", entity.args[5]);
    }
    if (kind === "Duct") triple(delivery, ns("duct"), here);
    if (kind === "Equipment") triple(delivery, ns("equipment"), here);
    if (kind === "Containment") {
      members(here, "contained", entity.args[4]);
      link(here, "storey", entity.args[5]);
    }
    if (kind === "Typing") {
      members(here, "typed", entity.args[4]);
      link(here, "type", entity.args[5]);
    }
    if (kind === "Membership") {
      members(here, "member", entity.args[4]);
      link(here, "system", entity.args[6]);
    }
  }
  return lines.sort().join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , file, profile = "wall-hosted"] = process.argv;
    if (process.argv.length > 4 || !file || (profile !== "wall-hosted" && profile !== "network") || statSync(file).size > 32 * 1024 * 1024) {
      throw new Error("Expected an IFC file of at most 32 MiB and optional wall-hosted or network profile");
    }
    process.stdout.write(exportGraph(readFileSync(file), profile));
  } catch (error) {
    console.error(`Graph export could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
