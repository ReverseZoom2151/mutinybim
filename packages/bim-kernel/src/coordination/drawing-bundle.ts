// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { declaredDxfDependencies, MAX_DRAWING_BYTES, type DeclaredDrawingDependency } from "./drawing-intake";

const fileLimit = 200;
const packageByteLimit = 64 * 1024 * 1024;
type Digest = ReturnType<typeof payloadDigest>;
const slotName = z.string().min(1).max(512);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const slotRole = z.enum(["drawing", "pdf-fallback", "asset"]);
const bundleId = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f]+$/);
const revision = z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f]+$/);
const savedSlot = z.object({
  path: slotName, role: slotRole, digest, byteLength: z.number().int().min(1).max(MAX_DRAWING_BYTES),
}).strict();
const savedBundle = z.object({
  schema: z.literal("mutiny-drawing-bundle/v1"),
  bundleId,
  revision,
  slots: z.array(savedSlot).min(1).max(fileLimit),
}).strict();
const drawingBundleManifest = z.object({
  bundleId, revision, files: z.array(z.object({ path: slotName, role: slotRole }).strict()).min(1).max(fileLimit),
}).strict();
export function parseDrawingBundleManifest(input: unknown) {
  const parsed = drawingBundleManifest.parse(input);
  return { ...parsed, files: parsed.files.map((file) => ({ ...file, path: drawingBundleSlotPath(file.path) })) };
}
export type DrawingBundleRole = z.output<typeof slotRole>;
export type DrawingBundleReceipt = z.output<typeof savedBundle> & { readonly digest: Digest };

export interface DrawingBundleStore {
  /** Content addressing is global to the store. A blob never owns the logical filenames that refer to it. */
  putBlob(digest: Digest, original: Uint8Array): Promise<void>;
  getBlob(digest: Digest): Promise<Uint8Array | null>;
  putReceipt(receipt: DrawingBundleReceipt): Promise<void>;
  getReceipt(digest: Digest): Promise<unknown>;
}

export interface DrawingBundleInput {
  readonly bundleId: string;
  readonly revision: string;
  readonly files: readonly { readonly path: string; readonly role: DrawingBundleRole; readonly original: Uint8Array }[];
}

const forbiddenWindowsName = /^(?:CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const dot = (s: string) => s === "" || s === "." || s === "..";
function validPart(part: string): boolean {
  return part.length <= 255 && !dot(part) && !/[\x00-\x1f<>:"|?*]|[. ]$/u.test(part) && !forbiddenWindowsName.test(part);
}

/** Portable package member, never a filesystem lookup. Preserve supplied spelling for evidence. */
export function drawingBundleSlotPath(path: string): string {
  const portable = slotName.parse(path).replaceAll("\\", "/");
  if (!portable.split("/").every(validPart)) throw new Error(`The drawing package path is not a portable relative slot: ${JSON.stringify(path)}.`);
  return portable;
}

function slotKey(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

/** Resolve a declaration from the file's logical slot, without opening files outside the bundle. */
export function drawingBundleReferencePath(declaringSlot: string, raw: string): string | null {
  const path = raw.replaceAll("\\", "/");
  if (!path || path.length > 512 || path.startsWith("/")) return null;
  const parts = drawingBundleSlotPath(declaringSlot).split("/").slice(0, -1);
  const relative = path.split("/");
  for (const [i, part] of relative.entries()) {
    if (part === "." && i !== relative.length - 1) continue;
    if (part === ".." && i !== relative.length - 1 && parts.length) { parts.pop(); continue; }
    if (!validPart(part)) return null;
    parts.push(part);
  }
  const resolved = parts.join("/");
  return resolved.length <= 512 ? resolved : null;
}

function verify(receipt: unknown, expected: Digest): DrawingBundleReceipt {
  const stored = savedBundle.extend({ digest }).parse(receipt);
  const { digest: self, ...body } = stored;
  if (self !== expected || payloadDigest(canonicalBytes(body)) !== expected) throw new Error("The drawing bundle receipt no longer matches its pinned digest.");
  assertSlots(body.slots);
  return { ...body, digest: expected };
}

function assertSlots(slots: z.output<typeof savedSlot>[]): void {
  const unique = new Set<string>();
  if (slots.reduce((total, slot) => total + slot.byteLength, 0) > packageByteLimit) throw new Error("The recorded drawing package exceeds its total byte limit.");
  for (const slot of slots) {
    if (drawingBundleSlotPath(slot.path) !== slot.path) throw new Error("A receipt path is not in portable form.");
    const key = slotKey(slot.path);
    if (unique.has(key)) throw new Error(`Two files occupy the same drawing bundle slot: ${slot.path}.`);
    unique.add(key);
    if (slot.role === "drawing" && !key.endsWith(".dxf")) throw new Error(`Use a text DXF for drawing slot ${slot.path}.`);
    if (slot.role === "pdf-fallback" && !key.endsWith(".pdf")) throw new Error(`Use PDF for fallback slot ${slot.path}.`);
  }
  if (!slots.some((slot) => slot.role === "drawing")) throw new Error("Name at least one DXF drawing slot. A fallback PDF is not the CAD source.");
}

function prepareDrawingBundle(input: DrawingBundleInput) {
  if (!input.files.length || input.files.length > fileLimit) throw new Error(`Provide between 1 and ${fileLimit} drawing package files.`);
  let total = 0;
  const blobs = new Map<Digest, Uint8Array>();
  const slots = input.files.map(({ path, role, original }) => {
    if (!original.length || original.length > MAX_DRAWING_BYTES || (total += original.length) > packageByteLimit) {
      throw new Error("A drawing package file is empty, exceeds the file limit, or the package exceeds its total byte limit.");
    }
    const copy = Uint8Array.from(original);
    const digest = payloadDigest(copy);
    if (!blobs.has(digest)) blobs.set(digest, copy);
    return { path: drawingBundleSlotPath(path), role, digest, byteLength: copy.length };
  });
  slots.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const body = savedBundle.parse({ schema: "mutiny-drawing-bundle/v1", bundleId: input.bundleId, revision: input.revision, slots });
  assertSlots(body.slots);
  const receipt = { ...body, digest: payloadDigest(canonicalBytes(body)) };
  return { receipt, blobs };
}

/** Writes originals only after validating every logical slot. The same bytes can fill different slots or bundles. */
export async function pinDrawingBundle(input: DrawingBundleInput, store: DrawingBundleStore): Promise<DrawingBundleReceipt> {
  const { receipt, blobs } = prepareDrawingBundle(input);
  for (const [digest, original] of blobs) {
    const existing = await store.getBlob(digest);
    if (existing === null) await store.putBlob(digest, original);
    else if (existing.length !== original.length || payloadDigest(existing) !== digest) throw new Error("Stored content doesn't match a drawing bundle blob digest.");
  }
  await store.putReceipt(receipt);
  return receipt;
}

export async function reopenDrawingBundle(wanted: Digest, store: DrawingBundleStore) {
  const receipt = verify(await store.getReceipt(wanted), wanted);
  const originals = new Map<Digest, Uint8Array>();
  const files = [];
  for (const slot of receipt.slots) {
    const digest = slot.digest;
    let original = originals.get(digest);
    if (original === undefined) {
      const read = await store.getBlob(digest);
      if (read === null) throw new Error(`The original bytes for drawing slot ${slot.path} are missing (${slot.digest}).`);
      if (payloadDigest(read) !== digest) throw new Error(`The original bytes for drawing slot ${slot.path} changed.`);
      original = Uint8Array.from(read);
      originals.set(digest, original);
    }
    if (original.length !== slot.byteLength) throw new Error(`The recorded size of drawing slot ${slot.path} does not match the original.`);
    files.push({ ...slot, original: Uint8Array.from(original) });
  }
  return { receipt, files };
}

export interface DrawingDependencyEvidence {
  readonly from: string;
  readonly declaration: DeclaredDrawingDependency;
  readonly expectedSlot: string | null;
  readonly pinnedSlot: string | null;
  readonly pinnedDigest: string | null;
  readonly state: "pinned" | "missing" | "outside-bundle" | "uninspectable" | "cycle";
  readonly cycle?: readonly string[];
}

type BundleFile = DrawingBundleReceipt["slots"][number] & { readonly original: Uint8Array };

function analyzeDrawingBundle(receipt: DrawingBundleReceipt, files: readonly BundleFile[]) {
  const bySlot = new Map(files.map((file) => [slotKey(file.path), file]));
  const dependencies: DrawingDependencyEvidence[] = [];
  const uninspectableDrawings = new Set<string>();
  const visited = new Set<string>();
  const branch: string[] = [];
  const inspect = (file: (typeof files)[number]) => {
    if (visited.has(file.path)) return;
    visited.add(file.path);
    branch.push(file.path);
    try {
      const declarations = declaredDxfDependencies(file.original);
      for (const declaration of declarations) {
        const expectedSlot = drawingBundleReferencePath(file.path, declaration.path);
        const pinned = expectedSlot === null ? undefined : bySlot.get(slotKey(expectedSlot));
        const basis = { from: file.path, declaration, expectedSlot, pinnedSlot: pinned?.path ?? null, pinnedDigest: pinned?.digest ?? null };
        if (expectedSlot === null) dependencies.push({ ...basis, state: "outside-bundle" });
        else if (!pinned || pinned.role === "pdf-fallback") dependencies.push({ ...basis, state: "missing" });
        else if (declaration.kind !== "xref") dependencies.push({ ...basis, state: "pinned" });
        else if (!slotKey(pinned.path).endsWith(".dxf")) dependencies.push({ ...basis, state: "uninspectable" });
        else if (branch.includes(pinned.path)) dependencies.push({
          ...basis, state: "cycle", cycle: [...branch.slice(branch.indexOf(pinned.path)), pinned.path],
        });
        else {
          inspect(pinned);
          dependencies.push({ ...basis, state: uninspectableDrawings.has(pinned.path) ? "uninspectable" : "pinned" });
        }
      }
    } catch { uninspectableDrawings.add(file.path); }
    finally { branch.pop(); }
  };
  for (const file of files) if (file.role === "drawing") inspect(file);
  return {
    receipt: receipt.digest,
    cadCoverage: uninspectableDrawings.size || dependencies.some((ref) => ref.state !== "pinned")
      ? "incomplete" as const : "all-inspected-declarations-pinned" as const,
    uninspectableDrawings: [...uninspectableDrawings].sort(),
    dependencies,
    fallbackPdfs: receipt.slots.filter((slot) => slot.role === "pdf-fallback"),
  };
}

/** Preview an exact proposed bundle in memory without saving, opening, or placing files. */
export function reviewDrawingBundle(input: DrawingBundleInput) {
  const { receipt, blobs } = prepareDrawingBundle(input);
  const files = receipt.slots.map((slot) => ({ ...slot, original: blobs.get(slot.digest)! }));
  return { pinned: false as const, proposedReceipt: receipt, ...analyzeDrawingBundle(receipt, files) };
}

/** Replay only verified bundle originals. The fallback is reported separately and never upgrades CAD coverage. */
export async function inspectDrawingBundle(wanted: Digest, store: DrawingBundleStore) {
  const { receipt, files } = await reopenDrawingBundle(wanted, store);
  return analyzeDrawingBundle(receipt, files);
}
