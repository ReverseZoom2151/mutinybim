// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { canonicalBytes, drawingBundleSlotPath, MAX_DRAWING_BYTES, payloadDigest } from "@permitzip/bim-kernel";
import type { DrawingBundleStore } from "@permitzip/bim-kernel";

const unknownDigest = (digest: string) => {
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error("Provide an exact sha256 drawing bundle digest.");
  return digest.slice("sha256:".length);
};
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

/** Source paths are logical bundle members. Read only the chosen folder, including after resolving links. */
export async function readDrawingBundleMember(folder: string, slot: string): Promise<Uint8Array> {
  const root = await realpath(folder), path = await realpath(resolve(root, drawingBundleSlotPath(slot)));
  const below = relative(root, path);
  if (!below || below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below)) throw new Error(`The source for drawing slot ${slot} is outside the chosen folder.`);
  const info = await stat(path);
  if (!info.isFile() || !info.size || info.size > MAX_DRAWING_BYTES) throw new Error(`Drawing slot ${slot} must be a non-empty file under the byte limit.`);
  return readFile(path);
}

async function optionalRead(path: string) {
  try { return await readFile(path); }
  catch (err) { if (missing(err)) return null; throw err; }
}

async function writeOnce(path: string, bytes: Uint8Array) {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temp = join(parent, `.stage-${randomUUID()}`);
  await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
  try {
    try { await link(temp, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!(await readFile(path)).equals(Buffer.from(bytes))) throw new Error("The existing immutable drawing package file has different bytes.");
    }
  } finally { await unlink(temp); }
}

export function openDrawingBundleStore(directory: string): DrawingBundleStore {
  const root = resolve(directory);
  const blob = (digest: string) => join(root, "blobs", unknownDigest(digest));
  const receipt = (digest: string) => join(root, "bundles", `${unknownDigest(digest)}.json`);
  return {
    async putBlob(digest, original) {
      if (payloadDigest(original) !== digest) throw new Error("Drawing blob bytes do not match their expected digest.");
      await writeOnce(blob(digest), original);
    },
    getBlob: (digest) => optionalRead(blob(digest)),
    putReceipt: (proved) => writeOnce(receipt(proved.digest), canonicalBytes(proved)),
    async getReceipt(digest) {
      const contents = await optionalRead(receipt(digest));
      if (contents === null) throw new Error("The drawing bundle receipt does not exist in this local store.");
      return JSON.parse(contents.toString("utf8")) as unknown;
    },
  };
}
