import { createHash } from "node:crypto";
import { canonicalBytes, parseDigest, payloadDigest } from "@permitzip/bim-kernel";
import { DrawingArchiveError } from "./drawing-archive";
import { parseModelFile } from "./model-file";

const maxSlots = 64;
const maxFileBytes = 8 * 1024 * 1024;
const maxTotalBytes = 32 * 1024 * 1024;
const maxManifestBytes = 64 * 1024;
const maxSnapshotBytes = 64 * 1024 * 1024;
const maxCopiesBytes = Math.ceil(maxTotalBytes / 3) * 4 + maxManifestBytes;

function fail(message: string): never { throw new DrawingArchiveError(message); }

function fields(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(label + " must be an object.");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key))) {
    fail(label + " has missing or unrecognized fields.");
  }
  return row;
}

function readJson(bytes: Uint8Array, limit: number, label: string): unknown {
  if (!bytes.length || bytes.length > limit) fail(label + " is empty or exceeds its size limit.");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    fail(label + " must be UTF-8 JSON.");
  }
}

function digestPin(value: unknown): string {
  if (typeof value !== "string") fail("Use a complete SHA-256, SHA-384, or SHA-512 digest.");
  const parsed = parseDigest(value);
  const size = parsed?.alg === "sha256" ? 64 : parsed?.alg === "sha384" ? 96 : parsed?.alg === "sha512" ? 128 : 0;
  if (!size || parsed?.hex.length !== size || value !== parsed.alg + ":" + parsed.hex) {
    fail("Use a complete SHA-256, SHA-384, or SHA-512 digest.");
  }
  return value;
}

function matches(bytes: Uint8Array, digest: string): boolean {
  const pin = parseDigest(digest)!;
  return createHash(pin.alg).update(bytes).digest("hex") === pin.hex;
}

function safePart(part: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9._ -]*$/u.test(part) && !/[. ]$/u.test(part)
    && !/^(?:AUX|CON|NUL|PRN|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part);
}

function cadFormat(slot: string): "dxf" | "dwg" | undefined {
  return /\.dxf$/iu.test(slot) ? "dxf" : /\.dwg$/iu.test(slot) ? "dwg" : undefined;
}

function exactSlot(value: unknown): string {
  if (typeof value !== "string" || value.length > 200 || !value.split("/").every(safePart) || !cadFormat(value)) {
    fail("Each archive slot must be a bundle-relative DWG or DXF name.");
  }
  return value;
}

function declaredSlot(from: string, value: string | null): string | undefined {
  if (!value || value.length > 200) return undefined;
  const slot = from.split("/").slice(0, -1);
  for (const part of value.replaceAll("\\", "/").split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (!slot.length) return undefined;
      slot.pop();
    } else {
      if (!safePart(part)) return undefined;
      slot.push(part);
    }
  }
  const resolved = slot.join("/");
  return resolved.length <= 200 && cadFormat(resolved) ? resolved : undefined;
}

function archivedPins(bytes: Uint8Array) {
  const row = fields(readJson(bytes, maxManifestBytes, "The Xref manifest"),
    ["format", "snapshotDigest", "underlayId", "rootSlot", "slots"], "The Xref manifest");
  if (row.format !== "mutiny-native-drawing-xref-manifest/v1" || typeof row.underlayId !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(row.underlayId) || !Array.isArray(row.slots)
    || row.slots.length < 1 || row.slots.length > maxSlots) {
    fail("Choose a supported Xref manifest with a saved underlay id and 1 to 64 pinned drawing slots.");
  }
  const pins = new Map<string, { bytes: number; digest: string }>();
  const folded = new Set<string>();
  let total = 0;
  for (const entry of row.slots) {
    const pin = fields(entry, ["slot", "bytes", "digest"], "A drawing pin");
    const slot = exactSlot(pin.slot);
    if (folded.has(slot.toLowerCase())) fail("The Xref manifest declares duplicate drawing slots.");
    if (typeof pin.bytes !== "number" || !Number.isSafeInteger(pin.bytes) || pin.bytes < 1 || pin.bytes > maxFileBytes) {
      fail("Each drawing pin must specify an exact length between 1 byte and 8 MiB.");
    }
    total += pin.bytes;
    if (total > maxTotalBytes) fail("The pinned drawings exceed 32 MiB in total.");
    folded.add(slot.toLowerCase());
    pins.set(slot, { bytes: pin.bytes, digest: digestPin(pin.digest) });
  }
  const rootSlot = exactSlot(row.rootSlot);
  if (!pins.has(rootSlot)) fail("The root drawing slot must be pinned.");
  return { underlayId: row.underlayId, snapshotDigest: digestPin(row.snapshotDigest), rootSlot, pins };
}

function explicitCopies(bytes: Uint8Array, pins: ReturnType<typeof archivedPins>["pins"], shared?: Uint8Array) {
  let total = 0;
  function decode(base64: unknown) {
    if (typeof base64 !== "string" || base64.length > Math.ceil(maxFileBytes / 3) * 4) {
      fail("A supplied copy exceeds the encoded drawing limit.");
    }
    const decoded = Buffer.from(base64, "base64");
    if (decoded.length < 1 || decoded.length > maxFileBytes || decoded.toString("base64") !== base64) {
      fail("Each supplied drawing must use nonempty canonical base64.");
    }
    total += decoded.length;
    if (total > maxTotalBytes) fail("The supplied drawings exceed 32 MiB in total.");
    return decoded;
  }

  const blobs = new Map<string, Uint8Array>();
  if (shared) {
    const pool = fields(readJson(shared, maxCopiesBytes, "The shared drawing bytes"), ["blobs"], "The shared drawing bytes");
    if (!Array.isArray(pool.blobs) || pool.blobs.length > maxSlots) fail("Choose at most 64 shared drawings.");
    for (const entry of pool.blobs) {
      const blob = fields(entry, ["digest", "base64"], "A shared drawing");
      const digest = digestPin(blob.digest);
      if (blobs.has(digest)) fail("Supply each shared drawing digest only once.");
      const data = decode(blob.base64);
      if (!matches(data, digest)) fail("A shared drawing does not match its declared digest.");
      blobs.set(digest, data);
    }
  }

  const row = fields(readJson(bytes, maxCopiesBytes, "The explicit copies"), ["copies"], "The explicit copies");
  if (!Array.isArray(row.copies) || row.copies.length > maxSlots) fail("Choose at most 64 explicitly supplied copies.");
  const outcome = new Map<string, { bytes: Uint8Array; provenance: "retained" | "alternate" }>();
  const declared = new Set<string>();
  for (const entry of row.copies) {
    const alias = entry && typeof entry === "object" && Object.hasOwn(entry, "blobDigest");
    const copy = fields(entry, ["slot", "provenance", alias ? "blobDigest" : "base64"], "An explicit copy");
    const slot = exactSlot(copy.slot);
    if (!pins.has(slot) || declared.has(slot)) fail("Supply at most one copy for each exactly named, pinned drawing slot.");
    declared.add(slot);
    if (copy.provenance !== "retained" && copy.provenance !== "alternate") fail("A copy must be declared retained or alternate.");
    // An absent alias is still missing, even if another slot has identical pinned bytes.
    const data = alias ? blobs.get(digestPin(copy.blobDigest)) : decode(copy.base64);
    if (data) outcome.set(slot, { bytes: data, provenance: copy.provenance });
  }
  return outcome;
}

export interface ArchivedXrefInput {
  readonly modelPath: string;
  readonly modelBytes: Uint8Array;
  readonly manifestBytes: Uint8Array;
  readonly manifestDigest: string;
  readonly copiesBytes: Uint8Array;
  readonly blobsBytes?: Uint8Array;
}

type XrefOutcome =
  | { readonly slot: string; readonly state: "reopened"; readonly copy: "retained" | "alternate"; readonly digest: string; readonly contentDigest: string; readonly bytes: number }
  | { readonly slot: string; readonly state: "copy_missing" | "bytes_differ" | "unreadable_drawing"; readonly digest: string };
type XrefEdge =
  | { readonly from: string; readonly state: "unusable_declaration" }
  | { readonly from: string; readonly to: string; readonly state: "listed" | "not_listed" | "cycle" };

/** Read-only closure of declarations in exact CAD copies. No lookup of declared paths or federation. */
export async function reviewArchivedDrawingXrefs(input: ArchivedXrefInput) {
  const manifestDigest = digestPin(input.manifestDigest);
  if (!input.manifestBytes.length || input.manifestBytes.length > maxManifestBytes || !matches(input.manifestBytes, manifestDigest)) {
    fail("The manifest does not match the independently supplied digest or exceeds 64 KiB.");
  }
  const archive = archivedPins(input.manifestBytes);
  if (!input.modelBytes.length || input.modelBytes.length > maxSnapshotBytes || !matches(input.modelBytes, archive.snapshotDigest)) {
    fail("The saved model bytes do not match the manifest snapshot or exceed 64 MiB.");
  }
  const model = parseModelFile(new TextDecoder().decode(input.modelBytes), input.modelPath);
  const underlay = model.elements[archive.underlayId];
  const format = cadFormat(archive.rootSlot);
  if (underlay?.kind !== "drawing_underlay" || underlay.source?.format !== format
    || typeof underlay.source.sourceFileDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(underlay.source.sourceFileDigest)
    || !Number.isSafeInteger(underlay.version) || underlay.version < 0
    || !Number.isSafeInteger(model.revision) || model.revision < 0) {
    fail("The snapshot has no matching saved CAD underlay with an exact original-file receipt.");
  }
  const originalDigest = underlay.source.sourceFileDigest;
  const copies = explicitCopies(input.copiesBytes, archive.pins, input.blobsBytes);
  const { inspectCadExternalDrawings } = await import("@permitzip/bim-cad");
  // Only raw declarations are reusable. Every slot has its own directory, provenance and cycle ancestry.
  const parsed = new Map<string, readonly (string | null)[]>();
  const visited = new Map<string, XrefOutcome>();
  const ancestors = new Set<string>();
  const edges: XrefEdge[] = [];
  function visit(slot: string) {
    if (visited.has(slot)) return;
    const pin = archive.pins.get(slot)!;
    const copy = copies.get(slot);
    if (!copy) {
      visited.set(slot, { slot, state: "copy_missing", digest: pin.digest });
      return;
    }
    if (copy.bytes.length !== pin.bytes || !matches(copy.bytes, pin.digest)
      || (slot === archive.rootSlot && payloadDigest(copy.bytes) !== originalDigest)) {
      visited.set(slot, { slot, state: "bytes_differ", digest: pin.digest });
      return;
    }
    const contentDigest = "sha384:" + createHash("sha384").update(copy.bytes).digest("hex");
    const format = cadFormat(slot)!;
    const key = format + ":" + contentDigest;
    let declarations = parsed.get(key);
    if (!declarations) {
      try {
        declarations = inspectCadExternalDrawings(copy.bytes, format);
        parsed.set(key, declarations);
      } catch {
        visited.set(slot, { slot, state: "unreadable_drawing", digest: pin.digest });
        return;
      }
    }
    visited.set(slot, { slot, state: "reopened", copy: copy.provenance, digest: pin.digest, contentDigest, bytes: pin.bytes });
    ancestors.add(slot);
    const targets = declarations.map((declaration) => declaredSlot(slot, declaration) ?? "").sort();
    for (const to of targets) {
      if (!to) edges.push({ from: slot, state: "unusable_declaration" });
      else if (!archive.pins.has(to)) edges.push({ from: slot, to, state: "not_listed" });
      else if (ancestors.has(to)) edges.push({ from: slot, to, state: "cycle" });
      else {
        edges.push({ from: slot, to, state: "listed" });
        visit(to);
      }
    }
    ancestors.delete(slot);
  }
  visit(archive.rootSlot);
  const unopenedPins = [...archive.pins.keys()].filter((slot) => !visited.has(slot)).sort();
  const complete = !unopenedPins.length && [...visited.values()].every((drawing) => drawing.state === "reopened")
    && edges.every((edge) => edge.state === "listed");
  const receipt = {
    format: "mutiny-native-drawing-xref-review/v1",
    scope: "native_external_drawing_declarations_in_exact_supplied_bytes",
    status: complete ? "complete" as const : "incomplete" as const,
    modelId: model.modelId, revision: model.revision, snapshotDigest: archive.snapshotDigest, manifestDigest,
    underlayId: underlay.id, underlayVersion: underlay.version, originalDigest, rootSlot: archive.rootSlot,
    drawings: [...visited.values()], edges, unopenedPins,
    modelChanged: false, geometryFederated: false, followedExternalPaths: false,
  };
  return { ...receipt, digest: "sha384:" + createHash("sha384").update(canonicalBytes(receipt)).digest("hex") };
}
