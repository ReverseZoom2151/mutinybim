import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { inspectLocalModel, type LocalModelReceipt } from "./model-receipt";

export interface DoctorCheck {
  readonly id: "cli" | "model";
  readonly status: "ok" | "failed" | "skipped";
  readonly message: string;
  readonly receipt?: LocalModelReceipt;
}

/** Reuses the model reader used by info. Never runs a script or starts a server. */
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
  return [ready, { id: "model", ...(await inspectLocalModel(read, modelFile)) }];
}
export { MAX_DOCTOR_MODEL_BYTES } from "./model-receipt";
