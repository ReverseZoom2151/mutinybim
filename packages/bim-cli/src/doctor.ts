import { FIRST_PARTY_ADDONS, installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkOptInList, OPT_IN_ADDONS_ENV, optInAddOnNames, optInProbeEntry, type OptInProbeEntry } from "@permitzip/bim-kernel/packs";
import { summarizeModel } from "@permitzip/bim-sync";
import { parseModelFile } from "./model-file";

export interface DoctorCheck {
  readonly id: "cli" | "tool-packs" | "opt-in-addons" | "model" | "folder";
  readonly status: "ok" | "failed" | "skipped" | "warning";
  readonly message: string;
  /** For an opt-in add-on: the package named in the list, which says nothing private. */
  readonly package?: string;
  /** For a failed opt-in add-on: not installed, broke while loading, or loaded and refused by the hosts. */
  readonly cause?: "missing" | "load_error" | "denied";
}

/** How the doctor reaches the opt-in add-on list and the packages it names. */
export interface DoctorOptIn {
  /** The environment the hosts read the list from. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Loads one listed package, as the tool server and dev server do at startup. */
  readonly load: (name: string) => Promise<unknown>;
}

/** The hosted app's saved model file: Main, its copies and history, under this format tag. */
const HOSTED_FILE_FORMAT = "mutinybim-web/model@2";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isNotInstalled(error: unknown, name: string): boolean {
  const code = isRecord(error) ? error.code : undefined;
  if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") return false;
  // Only the listed package itself counts as missing; a package it imports that is missing is a load error.
  const message = error instanceof Error ? error.message : "";
  return message.includes(`'${name}'`) || message.includes(`"${name}"`);
}

/** One check per listed opt-in add-on: carried, not installed, broke while loading, or refused by the hosts' own rules. */
async function optInChecks(optIn: DoctorOptIn): Promise<DoctorCheck[]> {
  let names: readonly string[];
  try {
    names = optInAddOnNames(optIn.env);
  } catch (error) {
    return [{ id: "opt-in-addons", status: "failed", message: `${error instanceof Error ? error.message : String(error)} Correct ${OPT_IN_ADDONS_ENV} and run the doctor again.` }];
  }
  if (names.length === 0) return [{ id: "opt-in-addons", status: "skipped", message: `${OPT_IN_ADDONS_ENV} lists no opt-in add-ons. The first-party add-ons are always on.` }];
  const firstPartyIds = FIRST_PARTY_ADDONS.map((p) => p.manifest.id);
  const carried: OptInProbeEntry[] = [];
  const checks: DoctorCheck[] = [];
  for (const name of names) {
    let entry: OptInProbeEntry;
    try {
      entry = optInProbeEntry(name, await optIn.load(name));
    } catch (error) {
      checks.push(isNotInstalled(error, name)
        ? { id: "opt-in-addons", package: name, status: "failed", cause: "missing", message: `${name} is listed in ${OPT_IN_ADDONS_ENV} but is not installed. Install it beside MutinyBIM, or take it off the list.` }
        : { id: "opt-in-addons", package: name, status: "failed", cause: "load_error", message: `${name} is installed but broke while loading. Reinstall it, or a version that matches this MutinyBIM, or take it off the list.` });
      continue;
    }
    // The hosts' own rules, against the add-ons that passed before this one: any problem is this one's.
    const problem = checkOptInList({ firstPartyIds, entries: [...carried, entry] }).problems[0];
    if (problem) {
      checks.push({ id: "opt-in-addons", package: name, status: "failed", cause: "denied", message: `${name} loaded, but the tool server and dev server refuse it: ${problem}. They will not start while it is listed. Take it off ${OPT_IN_ADDONS_ENV}, or use a package that fixes this.` });
      continue;
    }
    carried.push(entry);
    checks.push({ id: "opt-in-addons", package: name, status: "ok", message: `${name} loaded as add-on ${String(entry.id)} ${String(entry.version)}. Models that pin it can use it; no tools were enabled.` });
  }
  return checks;
}

function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A saved model server (Main with its history and copies), as the dev and hosted servers save it; null when the JSON is not one. */
function savedServer(raw: unknown): { readonly kind: string; readonly head: unknown; readonly history: number; readonly copies: number } | null {
  if (!isRecord(raw)) return null;
  const host = raw.format === HOSTED_FILE_FORMAT && isRecord(raw.host) ? raw.host : raw;
  if (!isRecord(host.main) || !isRecord(host.main.head)) return null;
  const history = Array.isArray(host.main.history) ? host.main.history.length : 0;
  const copies = isRecord(host.copies) ? Object.keys(host.copies).length : 0;
  return { kind: host === raw ? "a saved model server" : "a hosted app's saved model", head: host.main.head, history, copies };
}

/** Reuses the model reader, never loads a script, creates a tool host, or changes any file. */
export async function inspectLocalInstall(
  read: (file: string) => Promise<Uint8Array | null>,
  modelFile: string | undefined,
  options: {
    readonly toolPacks: boolean;
    readonly requireToolPacks: boolean;
    /** Absent: the opt-in add-on list is not checked. */
    readonly optIn?: DoctorOptIn;
    /** Whether the folder holding the file can take a new file, asked without writing one. Absent: not checked. */
    readonly folderWritable?: (file: string) => Promise<boolean>;
  },
): Promise<readonly DoctorCheck[]> {
  try {
    installFirstPartyAddOns();
  } catch {
    return [
      { id: "cli", status: "failed", message: "The built-in add-ons did not initialize. Reinstall matching MutinyBIM package versions." },
      { id: "model", status: "skipped", message: "The CLI could not start." },
    ];
  }
  const checks: DoctorCheck[] = [
    { id: "cli", status: "ok", message: `The local CLI and built-in add-ons loaded on Node ${process.versions.node}.` },
    options.toolPacks
      ? { id: "tool-packs", status: "ok", message: "The optional MCP tool-pack adapter loaded. No tools were enabled or served." }
      : { id: "tool-packs", status: options.requireToolPacks ? "failed" : "skipped", message: "The optional MCP tool-pack adapter is unavailable. Check that the matching package and its peers are installed." },
    ...(options.optIn ? await optInChecks(options.optIn) : []),
  ];
  const modelCheck = async (): Promise<DoctorCheck> => {
    if (!modelFile) return { id: "model", status: "skipped", message: "No file was given. Run mutiny doctor <file> to check a model." };
    let bytes: Uint8Array | null;
    try {
      bytes = await read(modelFile);
    } catch {
      return { id: "model", status: "failed", message: "The file could not be read. Check the file or mount permissions and try again." };
    }
    if (!bytes) return { id: "model", status: "failed", message: "There is no readable model file at that path. Check the path and try again." };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { id: "model", status: "failed", message: "The file is not a readable single-model snapshot. Open it with the version that saved it and check the file." };
    }
    let saved: ReturnType<typeof savedServer> = null;
    try {
      saved = savedServer(JSON.parse(text));
    } catch {
      // Not JSON: the snapshot reader below says so.
    }
    if (saved) {
      try {
        const { revision, elementCount } = summarizeModel(parseModelFile(JSON.stringify(saved.head), "The saved Main"));
        return { id: "model", status: "ok", message: `This is ${saved.kind}: Main is at revision ${revision} with ${countOf(elementCount, "element")}, ${countOf(saved.history, "saved change")} and ${countOf(saved.copies, "copy", "copies")}. Nothing was started. Other mutiny commands open one model: export Main's head to a model file to use them. This does not check the design.` };
      } catch {
        return { id: "model", status: "failed", message: `This is ${saved.kind}, but its Main is not a readable model. Open it with the version that saved it.` };
      }
    }
    try {
      const state = parseModelFile(text, "The supplied file");
      const { revision, elementCount } = summarizeModel(state);
      return { id: "model", status: "ok", message: `Opened revision ${revision} with ${elementCount} ${elementCount === 1 ? "element" : "elements"}. This does not check the design.` };
    } catch {
      return { id: "model", status: "failed", message: "The file is not a readable single-model snapshot. Open it with the version that saved it and check the file." };
    }
  };
  const model = await modelCheck();
  const folder = async (): Promise<DoctorCheck[]> => {
    if (!modelFile || model.status !== "ok" || !options.folderWritable) return [];
    let writable: boolean;
    try {
      writable = await options.folderWritable(modelFile);
    } catch {
      writable = false;
    }
    return [writable
      ? { id: "folder", status: "ok", message: "The folder holding the file takes new files, so a change applied to it can be saved there." }
      : { id: "folder", status: "warning", message: "The folder holding the file is read-only for you (a read-only mount or missing permission). Reading works; saving a change there will not. Copy the file to a folder you can write to before you apply changes." }];
  };
  return [...checks, model, ...(await folder())];
}
