import { createHash } from "node:crypto";
import { parseCadFile } from "@permitzip/bim-cad";
import { cadUtilityReviewBasis, reviewCadUtilityRevision } from "@permitzip/bim-pack-civil";
import { runCadUtilityEdit } from "./cad-utility-edit";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

async function readPinned(io: MutinyIo, path: string, digest: string) {
  const bytes = await io.readFile(path);
  if (bytes.length > 10_000_000) throw new Error("Use a source or model no larger than 10 MB for this review.");
  if (createHash("sha512").update(bytes).digest("hex") !== digest) throw new Error("Saved input bytes do not match the SHA-512 basis: " + path);
  return bytes;
}

function readCad(bytes: Uint8Array, path: string, unit: "mm" | "cm" | "m", selected: ReadonlySet<string>) {
  const maxSegments = 25_000;
  const cad = parseCadFile(bytes, { fileName: path, maxSegments });
  if (cad.cadUnit !== unit) throw new Error("The CAD file must explicitly declare the metric unit in the review basis: " + path);
  if (cad.warnings.length || cad.vectors.segments.length + (cad.vectors.segments3d?.length ?? 0) >= maxSegments) {
    throw new Error("The CAD reader reported incomplete geometry or reached its segment limit: " + path);
  }
  const lines = new Map<string, (readonly [readonly [number, number, number], readonly [number, number, number]])[]>();
  const flattenedLayers = new Set<string>();
  for (const [, , , , index] of cad.vectors.segments) {
    const name = cad.vectors.layers[index]?.name;
    if (name && selected.has(name)) flattenedLayers.add(name);
  }
  for (const [x, y, z, ex, ey, ez, index] of cad.vectors.segments3d ?? []) {
    const name = cad.vectors.layers[index]?.name;
    if (!name || !selected.has(name)) continue;
    const entries = lines.get(name) ?? [];
    entries.push([[x, y, z], [ex, ey, ez]]);
    lines.set(name, entries);
  }
  return { lines, flattenedLayers };
}

export async function runCadUtilityReview(mode: "review-cad" | "preview-cad" | "apply-cad", args: readonly string[], io: MutinyIo): Promise<number> {
  const [beforePath, afterPath, modelPath, basisPath, segmentId, approvedHash, destination] = args;
  const count = mode === "review-cad" ? 4 : mode === "preview-cad" ? 5 : 7;
  if (!beforePath || !afterPath || !modelPath || !basisPath || args.length !== count) {
    io.stderr("Use mutiny utility " + mode + " <baseline.dxf|dwg> <revised.dxf|dwg> <model.json> <basis.json>" +
      (mode === "review-cad" ? "" : mode === "preview-cad" ? " <segment-id>" : " <segment-id> <approved-plan-sha512> <new.model.json>"));
    return 2;
  }
  try {
    const basisBytes = await io.readFile(basisPath);
    if (basisBytes.length > 64_000) throw new Error("Use a review basis no larger than 64 KB.");
    const basis = cadUtilityReviewBasis.parse(JSON.parse(decode(basisBytes)));
    const [before, after, modelBytes] = await Promise.all([
      readPinned(io, beforePath, basis.baselineSha512), readPinned(io, afterPath, basis.revisedSha512), readPinned(io, modelPath, basis.nativeSha512),
    ]);
    const selected = new Set(basis.bindings.map((row) => row.layer));
    const model = parseModelFile(decode(modelBytes), modelPath);
    const review = reviewCadUtilityRevision(model,
      readCad(before, beforePath, basis.unit, selected), readCad(after, afterPath, basis.unit, selected), basis);
    if (mode !== "review-cad") {
      return await runCadUtilityEdit(model, review, segmentId!, createHash("sha512").update(basisBytes).digest("hex"), io,
        mode === "apply-cad" ? { hash: approvedHash!, destination: destination! } : null);
    }
    io.stdout(JSON.stringify(review, null, 2));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
