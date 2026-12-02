export { ModelFileError, modelFileText, parseModelFile } from "@permitzip/bim-sync/local-model-file";

/** The model id a new file gets from its name: `small-office.model.json` → `small-office`. */
export function modelIdForPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? "model";
  const stem = base.replace(/\.model\.json$/i, "").replace(/\.json$/i, "");
  const id = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return id || "model";
}
