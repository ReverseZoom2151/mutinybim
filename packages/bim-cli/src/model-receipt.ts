import { currentSchemaVersion, elementCount, schemaSteps, schemaVersionOf, type ModelState } from "@permitzip/bim-kernel";
import { readModelFile } from "./model-file";

export const MAX_DOCTOR_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_SCHEMA_EXAMPLES = 8;

interface SchemaExample {
  readonly kind: string;
  readonly stored: number;
  readonly supported: number;
}

interface FileFacts {
  readonly state: "readable" | "legacy-readable" | "read-with-omissions" | "unsupported-newer" | "not-assessed";
  readonly revision: number;
  readonly legacySettingsDecoded: boolean;
  readonly settingsOmitted: boolean;
  readonly olderRecords: number;
  readonly newerRecords: number;
  readonly uncheckedRecords: number;
  readonly newerExamples: readonly SchemaExample[];
}

type UnreadFile = { readonly state: "missing" | "unreadable"; readonly message: string };
type InspectedFile = UnreadFile | { readonly facts: FileFacts; readonly modelId: string; readonly message: string };

type BackupFact =
  | { readonly state: "earlier-same-model"; readonly revision: number; readonly compatibility: "readable" | "legacy-readable" }
  | { readonly state: "unverified"; readonly reason: "missing-model-identity" | "different-model" | "not-earlier" | "compatibility" }
  | { readonly state: "absent" | "unreadable" };

export interface LocalModelReceipt {
  readonly file: FileFacts | Pick<UnreadFile, "state">;
  readonly backup: BackupFact;
  readonly autosave: "unavailable";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reuse the registered record version facts. It doesn't call migration or validation commands. */
function inspectRecordVersions(elements: ModelState["elements"]) {
  let olderRecords = 0;
  let newerRecords = 0;
  let uncheckedRecords = 0;
  const examples = new Map<string, SchemaExample>();
  for (const [id, record] of Object.entries(elements)) {
    if (!isObject(record) || record.id !== id || !id || typeof record.kind !== "string" || !record.kind) throw new Error("Unreadable element envelope");
    const explicit = record.schemaVersion;
    if (Object.hasOwn(record, "schemaVersion") && (typeof explicit !== "number" || !Number.isSafeInteger(explicit) || explicit < 1)) {
      throw new Error("Unreadable record schema stamp");
    }
    if (schemaSteps(record.kind).length === 0) {
      if (typeof explicit === "number" && explicit > 1) uncheckedRecords += 1;
      continue;
    }
    const supported = currentSchemaVersion(record.kind);
    const stored = schemaVersionOf(record);
    if (stored < supported) olderRecords += 1;
    else if (stored > supported) {
      newerRecords += 1;
      if (examples.size < MAX_SCHEMA_EXAMPLES) examples.set(`${record.kind}:${stored}`, { kind: record.kind, stored, supported });
    }
  }
  return { olderRecords, newerRecords, uncheckedRecords, newerExamples: [...examples.values()] };
}

async function inspectFile(read: (file: string) => Promise<Uint8Array | null>, path: string): Promise<InspectedFile> {
  let bytes: Uint8Array | null;
  try { bytes = await read(path); }
  catch (error) {
    return { state: "unreadable", message: error instanceof RangeError
      ? "The model file exceeds the doctor's 64 MiB limit."
      : "The file could not be read. Check its permissions and try again." };
  }
  if (!bytes) return { state: "missing", message: "There is no model file at that path. Check the path and try again." };
  if (bytes.length > MAX_DOCTOR_MODEL_BYTES) return { state: "unreadable", message: "The model file exceeds the doctor's 64 MiB limit." };
  try {
    const { model, legacySettings, omittedSettings } = readModelFile(new TextDecoder("utf-8", { fatal: true }).decode(bytes), path, true);
    const schemas = inspectRecordVersions(model.elements);
    const state = schemas.newerRecords ? "unsupported-newer" as const
      : schemas.uncheckedRecords ? "not-assessed" as const
      : omittedSettings ? "read-with-omissions" as const
      : legacySettings || schemas.olderRecords ? "legacy-readable" as const
      : "readable" as const;
    const facts: FileFacts = { state, revision: model.revision, legacySettingsDecoded: legacySettings, settingsOmitted: omittedSettings, ...schemas };
    const count = elementCount(model.elements);
    const message = state === "unsupported-newer" ? "The file contains record versions newer than this CLI. Use a newer compatible build."
      : state === "not-assessed" ? "Compatibility could not be established for unrecognized record versions."
      : [
        `Opened revision ${model.revision} with ${count} ${count === 1 ? "element" : "elements"}. This does not check the design.`,
        ...(legacySettings ? ["Older settings were decoded in memory."] : []),
        ...(schemas.olderRecords ? [`${schemas.olderRecords} older records have registered edit upgrades. No record upgrade was run.`] : []),
        ...(omittedSettings ? ["Some settings were omitted by this reader. The file was not changed."] : []),
      ].join(" ");
    return { facts, modelId: model.modelId, message };
  } catch {
    return { state: "unreadable", message: "The file is not a supported single-model snapshot. Use a model file, not a model server backup." };
  }
}

function backupFact(original: InspectedFile, backup: InspectedFile): BackupFact {
  if (!("facts" in backup)) return { state: backup.state === "missing" ? "absent" : "unreadable" };
  if (backup.facts.state !== "readable" && backup.facts.state !== "legacy-readable") return { state: "unverified", reason: "compatibility" };
  if (!("facts" in original)) return { state: "unverified", reason: "missing-model-identity" };
  if (original.modelId !== backup.modelId) return { state: "unverified", reason: "different-model" };
  if (backup.facts.revision >= original.facts.revision) return { state: "unverified", reason: "not-earlier" };
  return { state: "earlier-same-model", revision: backup.facts.revision, compatibility: backup.facts.state };
}

const REASONS = {
  "missing-model-identity": "the current model identity could not be read",
  "different-model": "its model ID does not match the current file",
  "not-earlier": "it is not an earlier revision",
  "compatibility": "it could not be read without known compatibility gaps",
};

/** Read the named file and the previous-save path used by the local writer. Never discovers or copies other files. */
export async function inspectLocalModel(read: (file: string) => Promise<Uint8Array | null>, path: string) {
  const original = await inspectFile(read, path);
  const backup = backupFact(original, await inspectFile(read, `${path}.bak`));
  const file = "facts" in original ? original.facts : { state: original.state };
  const receipt: LocalModelReceipt = { file, backup, autosave: "unavailable" };
  const status = file.state === "readable" || file.state === "legacy-readable" ? "ok" as const : "failed" as const;
  const backupNote = backup.state === "earlier-same-model" ? `Found a readable .bak of the same model at earlier revision ${backup.revision}. Nothing was restored.`
    : backup.state === "unverified" ? `The .bak is not a verified earlier copy because ${REASONS[backup.reason]}.`
    : backup.state === "unreadable" ? "The .bak could not be read."
    : "No previous-save .bak was found.";
  return { status, receipt, message: `${original.message} ${backupNote} This CLI has no separate unsaved autosave store.` };
}
