import { randomUUID } from "node:crypto";
import { copyFile, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { asRevision, readModelSettings, type ModelState } from "@permitzip/bim-kernel";
import type { InMemoryHostPersistence } from "@permitzip/bim-sync";

/**
 * BIM_DEV_MODEL_FILE: the dev server opens one model file (the JSON
 * `mutiny new` and `npm run example -- <name> --out <dir>` write) instead of
 * a demo, and writes Main back to it after each edit, before the author hears
 * "saved". The file as it was at start is kept once as `<file>.bak`. Branches,
 * copies and saved versions stay in memory, as they do for a demo.
 * `mutiny serve <file>` starts the dev server this way.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a model file; throws an Error that says what is wrong. */
export async function readModelFile(file: string): Promise<ModelState> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    throw new Error(`BIM_DEV_MODEL_FILE ${file} couldn't be read as JSON (${err instanceof Error ? err.message : String(err)}). Make one with \`npm run mutiny -- new ${file}\`.`);
  }
  if (!isRecord(raw) || typeof raw.modelId !== "string" || !raw.modelId || typeof raw.revision !== "number" || !Number.isInteger(raw.revision) || raw.revision < 0 || !isRecord(raw.elements) || !Array.isArray(raw.connections) || !isRecord(raw.settings)) {
    throw new Error(`BIM_DEV_MODEL_FILE ${file} isn't one model (it needs modelId, revision, elements, connections and settings). Check it with \`npm run mutiny -- info ${file}\`.`);
  }
  return { ...(raw as unknown as ModelState), revision: asRevision(raw.revision), settings: readModelSettings(raw.settings) };
}

/** How many times a failed write is tried before the model stops taking edits. */
const WRITE_TRIES = 3;

/** Saves Main's head to `file` (atomically: a temp file renamed over it), keeping the file as it was at start as `<file>.bak`. */
export function modelFileSaver(file: string, head: () => Promise<ModelState>, log: (line: string) => void = (line) => console.log(line)): InMemoryHostPersistence {
  let backedUp = false;
  let last = Promise.resolve();
  const writeOnce = async () => {
    if (!backedUp) {
      await copyFile(file, `${file}.bak`);
      backedUp = true;
    }
    const model = await head();
    const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, `${JSON.stringify(model, null, 2)}\n`, { flag: "wx", flush: true });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    log(`[bim-devserver] saved ${file} at revision ${model.revision}`);
  };
  const save = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await writeOnce();
      } catch (err) {
        if (attempt >= WRITE_TRIES) throw err;
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
      }
    }
  };
  return {
    // One write at a time; each writes the head as it is then, so it holds every edit decided before it.
    save: () => {
      const next = last.then(save);
      last = next.catch(() => {});
      return next;
    },
  };
}
