// SPDX-License-Identifier: Apache-2.0
import { COMMAND_CATALOG, COMMAND_TARGETS, COMMAND_VERBS } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { ScriptBuildError } from "./working";

/** branches.commandCatalog: one kernel command, with its verb class and the kind of thing it acts on. */
export interface CommandCatalogRow {
  readonly type: string;
  readonly verb: string;
  readonly target: string;
}

/** branches.commandCatalog: a verb class, what it means and how many commands use it. */
export interface CommandVerbRow {
  readonly verb: string;
  readonly meaning: string;
  readonly commands: number;
}

export interface CommandCatalog {
  readonly verbs: readonly CommandVerbRow[];
  readonly targets: readonly string[];
  readonly commands: readonly CommandCatalogRow[];
}

const VERBS: readonly CommandVerbRow[] = Object.entries(COMMAND_VERBS).map(([verb, meaning]) => ({
  verb,
  meaning,
  commands: COMMAND_CATALOG.filter((row) => row.verb === verb).length,
}));
const ROWS: readonly CommandCatalogRow[] = COMMAND_CATALOG.map(({ type, verb, target }) => ({ type, verb, target }));

/**
 * What each kernel command does, read-only: a verb class and a target for
 * every command type a saved revision can carry (`branches.ownRevisions`'
 * `command`). The same rows for every model; reads nothing and changes nothing.
 */
export function commandCatalogRead(_ctx: ScriptContext, ...rest: readonly unknown[]): CommandCatalog {
  if (rest.length > 0) throw new ScriptBuildError("branches.commandCatalog(ctx) takes no options: it lists every kernel command.");
  return { verbs: VERBS.map((v) => ({ ...v })), targets: [...COMMAND_TARGETS], commands: ROWS.map((r) => ({ ...r })) };
}
