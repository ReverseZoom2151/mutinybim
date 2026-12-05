import path from "node:path";
import {
  appendFederationFieldObservations, buildFederationFrame, confirmFederationMilestone, confirmFieldCapture, exportFederationFrame, federationActivitiesFromNativeStages,
  FederationError, prepareFederationMilestone, prepareFieldCapture, readFederationMilestone, verifyFederationArtifactBytes, type FederationFrameMode, type FederationMilestone,
} from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const encode = (text: string) => new TextEncoder().encode(text);

export interface CoordinationCliArgs {
  readonly positional: readonly string[];
  readonly named: ReadonlyMap<string, string>;
}

async function jsonFile(io: MutinyIo, file: string): Promise<unknown> {
  try {
    return JSON.parse(decode(await io.readFile(file)));
  } catch (error) {
    throw new FederationError(`Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function value(args: CoordinationCliArgs, key: string): string {
  const found = args.named.get(key);
  if (!found) throw new FederationError(`Give --${key}.`);
  return found;
}

async function newFile(io: MutinyIo, file: string): Promise<void> {
  if (await io.readFileIfExists(file)) throw new FederationError(`${file} already exists. Use a new path to keep earlier evidence.`);
}

/** Local test or embedders may only offer the basic filesystem port. */
async function writeEvidence(io: MutinyIo, file: string, bytes: Uint8Array): Promise<void> {
  if (io.writeNewFile) return io.writeNewFile(file, bytes);
  await newFile(io, file);
  return io.writeFile(file, bytes);
}

/** Local-file paths stay out of receipts. The user selects a map of relative filenames. */
function localFileMap(raw: unknown, mapFile: string, label: "source" | "artifact"): ReadonlyMap<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new FederationError(`The ${label} map must map ${label === "source" ? "source IDs" : "expected SHA-256 digests"} to filenames.`);
  const out = new Map<string, string>();
  const folder = path.dirname(path.resolve(mapFile));
  for (const [id, file] of Object.entries(raw)) {
    if (typeof file !== "string" || /[\\:\u0000-\u001f]/.test(file) || file.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new FederationError(`Use a relative filename inside the ${label}-map folder for ${id}.`);
    }
    out.set(id, path.join(folder, ...file.split("/")));
  }
  return out;
}

async function checkedArtifacts(io: MutinyIo, milestone: FederationMilestone, file: string) {
  const paths = localFileMap(await jsonFile(io, file), file, "artifact");
  const known = new Set(milestone.plan.observations.flatMap((entry) => entry.fieldEvidence ? [entry.fieldEvidence.artifact.sha256] : []));
  if (paths.size > 64) throw new FederationError("Give at most 64 expected field artifact files.");
  let verified: ReturnType<typeof verifyFederationArtifactBytes> | undefined;
  let total = 0;
  for (const [digest, path] of paths) {
    if (!known.has(digest)) throw new FederationError(`The milestone contains no field artifact with digest ${digest}.`);
    const bytes = await io.readFileIfExists(path);
    if (!bytes) continue;
    total += bytes.byteLength;
    if (total > 128 * 1024 * 1024) throw new FederationError("Review at most 128 MB of field artifacts at once.");
    const checked = verifyFederationArtifactBytes([bytes], verified);
    if (!checked.digests.includes(digest)) throw new FederationError(`Field artifact ${digest} does not match the selected bytes.`);
    // Keep only verified digests between reads, never the artifact bodies in the exported receipt.
    verified = checked;
  }
  return verified;
}

export async function runCoordinationCli(io: MutinyIo, args: CoordinationCliArgs): Promise<{ readonly body: unknown; readonly message: string }> {
  const [action, file, extra] = args.positional;
  if (!file || extra || !["preview", "observe", "capture", "frame", "stages"].includes(action ?? "")) throw new FederationError("Use mutiny coordinate <preview|observe|capture|frame|stages> <JSON file>.");
  if (action === "preview") {
    const out = value(args, "out");
    await newFile(io, out);
    const previousPath = args.named.get("previous");
    const previous = previousPath && readFederationMilestone(await jsonFile(io, previousPath));
    const milestone = prepareFederationMilestone(await jsonFile(io, file), previous || undefined);
    await writeEvidence(io, out, encode(`${JSON.stringify(milestone, null, 2)}\n`));
    return { body: { status: "previewed", file: out, milestone: milestone.sha256, members: milestone.plan.members.length },
      message: `Previewed ${milestone.plan.members.length} members in ${out}. Review it before exporting. Review digest ${milestone.sha256}.` };
  }

  const receipt = readFederationMilestone(await jsonFile(io, file));
  if (action === "capture") {
    const registration = await jsonFile(io, value(args, "registration"));
    const confirmed = args.named.get("confirm");
    const candidate = prepareFieldCapture(receipt, registration);
    if (!confirmed) {
      if (args.named.has("out") || args.named.has("artifact") || args.named.has("review")) {
        throw new FederationError("Preview the capture registration first. Use its digest with --confirm before attaching exact bytes.");
      }
      return { body: { status: "previewed", candidate }, message: candidate.accuracy.withinTolerance
        ? `The controls agree within the stated tolerance. Reopen the original bytes with --confirm ${candidate.sha256}.`
        : "The controls exceed the stated tolerance. Correct the registration before attaching it." };
    }
    if (candidate.sha256 !== confirmed) throw new FederationError("The capture inputs changed. Review the current registration again.");
    if (!candidate.accuracy.withinTolerance) throw new FederationError("The controls exceed the stated tolerance. Correct the registration and review it again.");
    const out = value(args, "out");
    const checked = confirmFieldCapture(receipt, registration, { expectedSha256: confirmed, reviewRef: value(args, "review") },
      await io.readFile(value(args, "artifact")));
    await writeEvidence(io, out, encode(`${JSON.stringify(checked, null, 2)}\n`));
    return { body: { status: "attached", receipt: checked.sha256 }, message: `Wrote the reviewed capture receipt to ${out}. No capture bytes or source model were changed or copied.` };
  }
  if (action === "observe") {
    const out = value(args, "out");
    await newFile(io, out);
    const next = appendFederationFieldObservations(receipt, await jsonFile(io, value(args, "observations")));
    await writeEvidence(io, out, encode(`${JSON.stringify(next, null, 2)}\n`));
    const count = next.plan.observations.length - receipt.plan.observations.length;
    return { body: { status: "previewed", file: out, milestone: next.sha256, observationsAdded: count },
      message: `Previewed ${count} field observations in ${out}. Review digest ${next.sha256}. Claims do not show as progress until their artifacts are verified.` };
  }
  const milestone = action === "frame" ? confirmFederationMilestone(receipt, value(args, "confirm")) : receipt;
  const mapPath = value(args, "sources");
  const files = localFileMap(await jsonFile(io, mapPath), mapPath, "source");
  const mode = args.named.get("mode") ?? "coordination";
  if (mode !== "coordination" && mode !== "planned" && mode !== "observed") throw new FederationError("Choose coordination, planned, or observed mode.");
  const known = new Set(milestone.plan.sources.map((source) => source.id));
  for (const id of files.keys()) if (!known.has(id)) throw new FederationError(`The reviewed milestone has no source named ${id}.`);

  const snapshots = new Map<string, Uint8Array>();
  for (const [id, name] of files) {
    const bytes = await io.readFileIfExists(name);
    if (bytes) snapshots.set(id, bytes);
  }
  const input = {
    bytesFor: (source: { readonly id: string }) => snapshots.get(source.id),
    modelFrom: (bytes: Uint8Array, source: { readonly id: string }) => parseModelFile(decode(bytes), source.id),
  };
  if (action === "stages") {
    const body = federationActivitiesFromNativeStages(milestone, input);
    return { body, message: `${body.activities.length} planned activities and ${body.unread.length} members without readable stage dates. Use --json to read the candidate mappings.` };
  }

  const out = value(args, "out");
  if (!out.toLowerCase().endsWith(".glb")) throw new FederationError("Write the 3D frame to a new .glb file.");
  const manifestFile = `${out}.json`;
  await newFile(io, out);
  await newFile(io, manifestFile);
  const artifactPath = args.named.get("artifacts");
  const artifacts = artifactPath ? await checkedArtifacts(io, milestone, artifactPath) : undefined;
  const frame = buildFederationFrame(milestone, value(args, "date"), mode satisfies FederationFrameMode, input, artifacts);
  const { glb, manifest } = exportFederationFrame(frame);
  await writeEvidence(io, out, glb);
  await writeEvidence(io, manifestFile, encode(manifest));
  const missing = frame.rows.filter((row) => row.geometry === "source-unavailable" || row.geometry === "no-3d-geometry").length;
  return { body: { status: "written", out, manifest: manifestFile, built: frame.scene.nodes.length, missing },
    message: `Wrote ${out} and ${manifestFile}. ${frame.scene.nodes.length} meshes, ${missing} selected members with unavailable geometry. No source model was changed.` };
}
