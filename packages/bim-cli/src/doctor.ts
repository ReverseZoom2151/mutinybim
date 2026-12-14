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
  /** Failure category for an add-on or model file, without input paths or loader details. */
  readonly cause?: "missing" | "load_error" | "denied" | "unreadable" | "invalid_model" | "stale" | "newer";
}

/** How the doctor reaches the opt-in add-on list and the packages it names. */
export interface DoctorOptIn {
  /** The environment the hosts read the list from. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Only present for an explicit trusted module probe. A normal doctor read does not import add-ons. */
  readonly load?: (name: string) => Promise<unknown>;
}

/** The hosted app's saved model file: Main, its copies and history, under this format tag. */
const HOSTED_FILE_FORMAT = "mutinybim-web/model@2";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isNotInstalled(error: unknown, name: string): boolean {
  const code = isRecord(error) ? error.code : undefined;
  if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") return false;
  // Only the listed package itself counts as missing; a package it imports that is missing is a load error.
  const message = error instanceof Error ? error.message : "";
  return /^Cannot find (?:package|module) ['"]([^'"]+)['"]/.exec(message)?.[1] === name;
}

/** One check per listed opt-in add-on: carried, not installed, broke while loading, or refused by the hosts' own rules. */
async function optInChecks(optIn: DoctorOptIn): Promise<DoctorCheck[]> {
  let names: readonly string[];
  try {
    names = optInAddOnNames(optIn.env);
  } catch {
    // The bad list may contain a private path or a credential pasted in error.
    return [{ id: "opt-in-addons", status: "failed", message: "Correct MUTINYBIM_OPT_IN_ADDONS: give comma-separated package names, not paths or other values." }];
  }
  if (names.length === 0) return [{ id: "opt-in-addons", status: "skipped", message: "MUTINYBIM_OPT_IN_ADDONS lists no opt-in add-ons. The first-party add-ons are always on." }];
  const load = optIn.load;
  if (!load) return [{ id: "opt-in-addons", status: "skipped", message: "The opt-in list contains package names. Use --probe-opt-in-addons to load packages you trust and check how the local hosts would treat them." }];
  const firstPartyIds = FIRST_PARTY_ADDONS.map((p) => p.manifest.id);
  const carried: OptInProbeEntry[] = [];
  const checks: DoctorCheck[] = [];
  for (const name of names) {
    let entry: OptInProbeEntry;
    try {
      entry = optInProbeEntry(name, await load(name));
    } catch (error) {
      checks.push(isNotInstalled(error, name)
        ? { id: "opt-in-addons", package: name, status: "failed", cause: "missing", message: `${name} is listed in ${OPT_IN_ADDONS_ENV} but is not installed. Install it beside MutinyBIM, or take it off the list.` }
        : { id: "opt-in-addons", package: name, status: "failed", cause: "load_error", message: `${name} is installed but broke while loading. Reinstall it, or a version that matches this MutinyBIM, or take it off the list.` });
      continue;
    }
    // The hosts' own rules, against the add-ons that passed before this one: any problem is this one's.
    const problem = checkOptInList({ firstPartyIds, entries: [...carried, entry] }).problems[0];
    if (problem) {
      // The manifest is package-controlled. Do not copy unknown ids, versions or loader errors into a report.
      const duplicate = carried.find((p) => p.id === entry.id);
      const reason = !entry.hasPack ? "it has no add-on pack export"
        : typeof entry.id !== "string" || typeof entry.version !== "string" ? "its add-on pack lacks an id or version"
        : entry.firstParty || firstPartyIds.includes(entry.id) ? "it claims a first-party add-on"
        : duplicate ? "it uses the same add-on id as " + duplicate.package
        : "it does not meet the local opt-in rules";
      checks.push({ id: "opt-in-addons", package: name, status: "failed", cause: "denied", message: name + " loaded, but the local hosts refuse it: " + reason + ". Remove it from MUTINYBIM_OPT_IN_ADDONS or use a corrected package." });
      continue;
    }
    carried.push(entry);
    checks.push({ id: "opt-in-addons", package: name, status: "ok", message: name + " loaded and passed the local opt-in manifest checks. No tools were enabled or model pins changed." });
  }
  return checks;
}

function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A saved model server (Main with its history and copies), as the dev and hosted servers save it; null when the JSON is not one. */
function savedServer(raw: unknown): { readonly kind: string; readonly head: unknown; readonly history: number; readonly copies: number; readonly recognized: boolean } | null {
  if (!isRecord(raw)) return null;
  if (raw.format !== undefined && raw.format !== HOSTED_FILE_FORMAT) return null;
  const host = raw.format === HOSTED_FILE_FORMAT ? raw.host : raw;
  if (!isRecord(host) || !isRecord(host.main) || !isRecord(host.main.head)) return null;
  const history = Array.isArray(host.main.history) ? host.main.history.length : -1;
  const copies = isRecord(host.copies) && Object.values(host.copies).every(Array.isArray) ? Object.keys(host.copies).length : -1;
  return { kind: host === raw ? "a saved model server" : "a hosted app's saved model", head: host.main.head, history, copies, recognized: history >= 0 && copies >= 0 && isRecord(host.registry) };
}

/** Reuses the model reader, never loads a script, creates a tool host, or changes any file. */
export async function inspectLocalInstall(
  read: (file: string) => Promise<Uint8Array | null>,
  modelFile: string | undefined,
  options: {
    readonly expectedRevision?: number;
    readonly toolPacks: boolean;
    readonly requireToolPacks: boolean;
    /** Absent: the opt-in add-on list is not checked. */
    readonly optIn?: DoctorOptIn;
    /** Whether the folder holding the file can take a new file, asked without writing one. Absent: not checked. */
    readonly folderAccess?: (file: string) => Promise<"permitted" | "denied" | "read_only" | "unknown">;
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
  const mismatch = (revision: number): DoctorCheck | null => {
    const expected = options.expectedRevision;
    if (!Number.isSafeInteger(revision) || revision < 0) {
      return { id: "model", status: "failed", cause: "invalid_model", message: "The revision cannot be read exactly. Export a supported snapshot from its source." };
    }
    if (expected === undefined || revision === expected) return null;
    return {
      id: "model", status: "failed", cause: revision < expected ? "stale" : "newer",
      message: `Opened revision ${revision}, ${revision < expected ? "older" : "newer"} than expected revision ${expected}. Check the intended model and export the requested revision.`,
    };
  };
  const modelCheck = async (): Promise<DoctorCheck> => {
    if (!modelFile) return { id: "model", status: "skipped", message: "No file was given. Run mutiny doctor <file> to check a model." };
    let bytes: Uint8Array | null;
    try {
      bytes = await read(modelFile);
    } catch {
      return { id: "model", status: "failed", cause: "unreadable", message: "The file could not be read. Check the file or mount permissions and try again." };
    }
    if (!bytes) return { id: "model", status: "failed", cause: "missing", message: "There is no readable model file at that path. Check the path and try again." };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { id: "model", status: "failed", cause: "invalid_model", message: "The file is not a readable single-model snapshot. Open it with the version that saved it and check the file." };
    }
    let saved: ReturnType<typeof savedServer> = null;
    try {
      saved = savedServer(JSON.parse(text));
    } catch {
      // Not JSON: the snapshot reader below says so.
    }
    if (saved) {
      if (!saved.recognized) return { id: "model", status: "failed", cause: "invalid_model", message: "This appears to be a saved model server, but its Main, history, or copies envelope is incomplete. Use the version that saved it." };
      try {
        const { revision, elementCount } = summarizeModel(parseModelFile(JSON.stringify(saved.head), "The saved Main"));
        return mismatch(revision) ?? { id: "model", status: "ok", message: `This is ${saved.kind}: Main is at revision ${revision} with ${countOf(elementCount, "element")}, ${countOf(saved.history, "saved change")} and ${countOf(saved.copies, "copy", "copies")}. This reads Main and counts records; it does not restore or validate the history or copies. Other mutiny commands open one model: export Main's head to a model file to use them. This does not check the design.` };
      } catch {
        return { id: "model", status: "failed", cause: "invalid_model", message: `This is ${saved.kind}, but its Main is not a readable model. Open it with the version that saved it.` };
      }
    }
    try {
      const state = parseModelFile(text, "The supplied file");
      const { revision, elementCount } = summarizeModel(state);
      return mismatch(revision) ?? { id: "model", status: "ok", message: `Opened revision ${revision} with ${elementCount} ${elementCount === 1 ? "element" : "elements"}. This does not check the design.` };
    } catch {
      return { id: "model", status: "failed", cause: "invalid_model", message: "The file is not a readable single-model snapshot. Open it with the version that saved it and check the file." };
    }
  };
  const model = await modelCheck();
  const folder = async (): Promise<DoctorCheck[]> => {
    if (!modelFile || model.status !== "ok" || !options.folderAccess) return [];
    const access = await options.folderAccess(modelFile).catch(() => "unknown" as const);
    if (access === "permitted") return [{ id: "folder", status: "ok", message: "The operating system did not reject a write-access check on the parent folder. No write was attempted, so saving is not guaranteed." }];
    if (access === "denied") return [{ id: "folder", status: "warning", message: "The operating system denied write access to the parent folder. The file is readable. If you mean to edit a copy, use an authorized writable location." }];
    if (access === "read_only") return [{ id: "folder", status: "warning", message: "The operating system reported a read-only filesystem for the parent folder. The file is readable. If you mean to edit a copy, use an authorized writable location." }];
    return [{ id: "folder", status: "skipped", message: "This host did not report a reliable write-access result for the parent folder. No write was attempted." }];
  };
  return [...checks, model, ...(await folder())];
}
