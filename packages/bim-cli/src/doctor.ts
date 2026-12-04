import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { summarizeModel } from "@permitzip/bim-sync";
import { ModelFileError, parseModelFile } from "./model-file";

export interface DoctorCheck {
  readonly id: "cli" | "model";
  readonly status: "ok" | "failed" | "skipped";
  readonly message: string;
}

/** Reuses the same model reader and summary as info. Never runs a script or starts a server. */
export async function inspectLocalInstall(read: (file: string) => Promise<Uint8Array | null>, modelFile: string | undefined): Promise<readonly DoctorCheck[]> {
  try {
    installFirstPartyAddOns();
  } catch {
    return [
      { id: "cli", status: "failed", message: "The built-in add-ons did not initialize. Reinstall matching MutinyBIM package versions." },
      { id: "model", status: "skipped", message: "The CLI could not start." },
    ];
  }
  const ready: DoctorCheck = { id: "cli", status: "ok", message: "The local CLI and built-in add-ons loaded." };
  if (!modelFile) return [ready, { id: "model", status: "skipped", message: "No file was given. Run mutiny doctor <file> to check a model." }];
  const modelCheck = async (): Promise<DoctorCheck> => {
    let bytes: Uint8Array | null;
    try {
      bytes = await read(modelFile);
    } catch {
      return { id: "model", status: "failed", message: "The file could not be read. Check its permissions and try again." };
    }
    if (!bytes) return { id: "model", status: "failed", message: "There is no model file at that path. Check the path and try again." };
    try {
      const state = parseModelFile(new TextDecoder().decode(bytes), modelFile);
      const { revision, elementCount } = summarizeModel(state);
      return { id: "model", status: "ok", message: `Opened revision ${revision} with ${elementCount} ${elementCount === 1 ? "element" : "elements"}. This does not check the design.` };
    } catch (error) {
      return { id: "model", status: "failed", message: error instanceof ModelFileError
        ? "The file is not a supported single-model snapshot. Use a model file, not a model server backup."
        : "The model could not be summarized. Open it with the version that saved it and check the file." };
    }
  };
  return [ready, await modelCheck()];
}
