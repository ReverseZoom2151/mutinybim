// SPDX-License-Identifier: Apache-2.0
//
// The app adapter contract (#3527). An adapter is data, checked here against a schema once, where it comes in: what
// must be true before a run, the routes to try in order (the app's own command line, the file format, then the
// screen), what is checked from outside the app afterwards, the files the evaluator reads, what the app may change on
// the machine, the program it may start, and how it avoids save prompts. Nothing here starts a program, reads a file or
// binds a window: those are later slices. An adapter field can never grant authority the runner does not already hold.

import { createHash } from "node:crypto";
import { z } from "zod";

/** The route order is fixed: a headless command first, the file format second, the screen last. */
export const ROUTE_KINDS = ["cli", "file", "screen"] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const DANGER_LEVELS = ["low", "medium", "high"] as const;
export type DangerLevel = (typeof DANGER_LEVELS)[number];

export type AdapterDecision = "allow" | "ask" | "refuse";

export interface FileRef {
  readonly name: string;
  readonly extension: string;
}

export interface Executable {
  /** An absolute path. `*` may stand for one whole directory name (a version folder), never for the program's name. */
  readonly path_pattern: string;
  /** sha384 of the program, lower-case hex. */
  readonly sha384: string;
}

export type Precondition =
  | { readonly kind: "input_exists"; readonly input: string }
  | { readonly kind: "input_not_open"; readonly input: string }
  | { readonly kind: "app_version"; readonly versions: readonly string[] };

export type Route =
  | { readonly kind: "cli"; readonly args: readonly string[] }
  | { readonly kind: "file"; readonly format: string; readonly direction: "read" | "write" }
  | { readonly kind: "screen"; readonly args: readonly string[] };

/** Checked from outside the app. There is deliberately no kind for the app's own message: a toast is not proof. */
export type Postcondition =
  | { readonly kind: "exists"; readonly output: string }
  | { readonly kind: "newer_than_run_start"; readonly output: string }
  | { readonly kind: "min_bytes"; readonly output: string; readonly bytes: number }
  | { readonly kind: "parses"; readonly output: string; readonly as: string };

export interface SideEffect {
  /** An open list (temp files, recent files, settings, ...), so a plain string. */
  readonly what: string;
  readonly reversible: boolean;
  readonly danger: DangerLevel;
}

export type OpenReadOnly = { readonly method: "read_only_flag"; readonly flag: string } | { readonly method: "disposable_copy" };

export interface Adapter {
  readonly id: string;
  readonly app: string;
  readonly inputs: readonly FileRef[];
  readonly outputs: readonly FileRef[];
  readonly preconditions: readonly Precondition[];
  readonly routes: readonly Route[];
  readonly postconditions: readonly Postcondition[];
  readonly side_effects: readonly SideEffect[];
  /** Required when a route starts the app (`cli` or `screen`). */
  readonly executable?: Executable;
  readonly open_read_only: OpenReadOnly;
}

export interface CheckedAdapter extends Adapter {
  /** sha384 of the adapter as checked, so a trace can say which adapter a run used. */
  readonly digest: string;
}

export type AdapterCheck =
  | { readonly ok: true; readonly adapter: CheckedAdapter; readonly ignored: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] };

const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const text = z.string().min(1).max(200);
const fileRef = z.looseObject({ name: slug, extension: z.string().regex(/^\.[a-z0-9]{1,8}$/) });
const arg = z.string().min(1).max(400);
const args = z.array(arg).max(32);

const precondition = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("input_exists"), input: slug }),
  z.looseObject({ kind: z.literal("input_not_open"), input: slug }),
  z.looseObject({ kind: z.literal("app_version"), versions: z.array(text).min(1).max(16) }),
]);
const route = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("cli"), args }),
  z.looseObject({ kind: z.literal("file"), format: slug, direction: z.enum(["read", "write"]) }),
  z.looseObject({ kind: z.literal("screen"), args }),
]);
const postcondition = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("exists"), output: slug }),
  z.looseObject({ kind: z.literal("newer_than_run_start"), output: slug }),
  z.looseObject({ kind: z.literal("min_bytes"), output: slug, bytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
  z.looseObject({ kind: z.literal("parses"), output: slug, as: slug }),
]);
const sideEffect = z.looseObject({ what: text, reversible: z.boolean(), danger: z.enum(DANGER_LEVELS) });
const executable = z.looseObject({ path_pattern: z.string().min(2).max(400), sha384: z.string().regex(/^[0-9a-f]{96}$/) });
const openReadOnly = z.discriminatedUnion("method", [
  z.looseObject({ method: z.literal("read_only_flag"), flag: arg }),
  z.looseObject({ method: z.literal("disposable_copy") }),
]);

const adapterShape = {
  id: slug,
  app: text,
  inputs: z.array(fileRef).max(8),
  outputs: z.array(fileRef).min(1).max(8),
  preconditions: z.array(precondition).max(32),
  routes: z.array(route).min(1).max(3),
  postconditions: z.array(postcondition).min(1).max(64),
  side_effects: z.array(sideEffect).max(32),
  executable: executable.optional(),
  open_read_only: openReadOnly,
};
const adapterSchema = z.looseObject(adapterShape);
const KNOWN_FIELDS = new Set(Object.keys(adapterShape));

/** Programs that run other programs or scripts. An adapter never starts one: arguments would become commands. */
const SHELLS = new Set([
  "bash", "cmd", "conhost", "cscript", "dash", "fish", "ksh", "mshta", "node", "perl", "powershell", "powershell_ise", "pwsh",
  "python", "python3", "pythonw", "regsvr32", "ruby", "rundll32", "sh", "wscript", "wsl", "zsh",
]);

const PLACEHOLDER = /\{([a-z]+):([a-z0-9_-]+)\}/g;

function checkExecutable(path: string): string[] {
  const problems: string[] = [];
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  if (!windows && !path.startsWith("/")) problems.push("executable.path_pattern must be an absolute path");
  if (path.startsWith("\\\\") || path.startsWith("//")) problems.push("executable.path_pattern may not be a network path");
  if (/[%$~`]|\{|\}/.test(path)) problems.push("executable.path_pattern may not hold variables, ~ or braces");
  const segments = path.slice(windows ? 3 : 1).split(/[\\/]/);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) problems.push("executable.path_pattern has an empty, . or .. folder");
  if (segments.some((segment) => segment.includes("*") && segment !== "*")) problems.push("executable.path_pattern: * must stand for one whole folder name");
  if (/[?[\]]/.test(path)) problems.push("executable.path_pattern allows only * as a wildcard");
  const program = segments.at(-1) ?? "";
  if (program.includes("*")) problems.push("executable.path_pattern must name the program exactly");
  if (SHELLS.has(program.toLowerCase().replace(/\.(exe|com|bat|cmd|ps1)$/, ""))) problems.push(`executable.path_pattern names a shell or script host (${program})`);
  if (/\.(bat|cmd|ps1|vbs|js|sh)$/i.test(program)) problems.push("executable.path_pattern names a script, not a program");
  return problems;
}

/** Arguments reach the program as a list, never through a shell. They name files only through placeholders. */
function checkArgs(where: string, list: readonly string[], inputs: ReadonlySet<string>, outputs: ReadonlySet<string>, open: OpenReadOnly): string[] {
  const problems: string[] = [];
  for (const value of list) {
    if (/[\0\r\n]/.test(value)) problems.push(`${where}: an argument holds a control character`);
    if (/:\/\//.test(value)) problems.push(`${where}: an argument may not hold an address; a route never writes into a MutinyBIM model`);
    const literal = value.replace(PLACEHOLDER, "");
    if (/[{}]/.test(literal)) problems.push(`${where}: an argument holds an unknown placeholder`);
    if (/(^|[=\s])([A-Za-z]:[\\/]|\\\\|\/)/.test(literal)) problems.push(`${where}: an argument may not name a path; use {input:..}, {copy:..} or {output:..}`);
    for (const [, kind = "", name = ""] of value.matchAll(PLACEHOLDER)) {
      if (kind === "output") {
        if (!outputs.has(name)) problems.push(`${where}: {output:${name}} is not a declared output`);
      } else if (kind === "input" || kind === "copy") {
        if (!inputs.has(name)) problems.push(`${where}: {${kind}:${name}} is not a declared input`);
        if (kind === "input" && open.method === "disposable_copy") problems.push(`${where}: with a disposable copy, open {copy:${name}}, never the original`);
      } else {
        problems.push(`${where}: {${kind}:${name}} is not a known placeholder`);
      }
    }
  }
  if (open.method === "read_only_flag" && !list.includes(open.flag)) problems.push(`${where}: the read-only flag ${open.flag} is missing`);
  return problems;
}

type Parsed = z.infer<typeof adapterSchema>;

function crossCheck(data: Parsed): string[] {
  const problems: string[] = [];
  const inputs = new Set(data.inputs.map((file) => file.name));
  const outputs = new Set(data.outputs.map((file) => file.name));
  if (inputs.size !== data.inputs.length) problems.push("inputs: two inputs share a name");
  if (outputs.size !== data.outputs.length) problems.push("outputs: two outputs share a name");
  for (const name of outputs) if (inputs.has(name)) problems.push(`outputs: ${name} is also an input; an output is always a new file`);

  const order = data.routes.map((entry) => ROUTE_KINDS.indexOf(entry.kind));
  if (new Set(order).size !== order.length) problems.push("routes: each kind may appear once");
  if (order.some((rank, index) => index > 0 && rank <= (order[index - 1] ?? -1))) problems.push("routes: the order is cli, then file, then screen");

  const open = data.open_read_only;
  const startsApp = data.routes.some((entry) => entry.kind !== "file");
  if (startsApp && !data.executable) problems.push("executable: a cli or screen route needs an executable");
  if (!startsApp && data.executable) problems.push("executable: only a cli or screen route starts a program");
  if (data.executable) problems.push(...checkExecutable(data.executable.path_pattern));
  for (const entry of data.routes) {
    if (entry.kind !== "file") problems.push(...checkArgs(`routes.${entry.kind}`, entry.args, inputs, outputs, open));
  }

  for (const entry of data.preconditions) {
    if (entry.kind !== "app_version" && !inputs.has(entry.input)) problems.push(`preconditions: ${entry.input} is not a declared input`);
  }
  for (const name of inputs) {
    if (!data.preconditions.some((entry) => entry.kind === "input_exists" && entry.input === name)) problems.push(`preconditions: input ${name} needs input_exists`);
  }
  if (startsApp && !data.preconditions.some((entry) => entry.kind === "app_version")) problems.push("preconditions: a route that starts the app needs app_version");

  for (const entry of data.postconditions) {
    if (!outputs.has(entry.output)) problems.push(`postconditions: ${entry.output} is not a declared output`);
  }
  for (const name of outputs) {
    for (const kind of ["exists", "newer_than_run_start"] as const) {
      if (!data.postconditions.some((entry) => entry.kind === kind && entry.output === name)) problems.push(`postconditions: output ${name} needs ${kind}`);
    }
  }
  return problems;
}

/** Keeps only the fields this contract knows, so an unlisted field can never reach the runner. */
function normalise(data: Parsed): Adapter {
  const file = (entry: FileRef): FileRef => ({ name: entry.name, extension: entry.extension });
  const pre = (entry: Precondition): Precondition =>
    entry.kind === "app_version" ? { kind: entry.kind, versions: [...entry.versions] } : { kind: entry.kind, input: entry.input };
  const way = (entry: Route): Route =>
    entry.kind === "file" ? { kind: "file", format: entry.format, direction: entry.direction } : { kind: entry.kind, args: [...entry.args] };
  const post = (entry: Postcondition): Postcondition => {
    if (entry.kind === "min_bytes") return { kind: entry.kind, output: entry.output, bytes: entry.bytes };
    if (entry.kind === "parses") return { kind: entry.kind, output: entry.output, as: entry.as };
    return { kind: entry.kind, output: entry.output };
  };
  const open: OpenReadOnly = data.open_read_only.method === "read_only_flag" ? { method: "read_only_flag", flag: data.open_read_only.flag } : { method: "disposable_copy" };
  return {
    id: data.id,
    app: data.app,
    inputs: data.inputs.map(file),
    outputs: data.outputs.map(file),
    preconditions: data.preconditions.map(pre),
    routes: data.routes.map(way),
    postconditions: data.postconditions.map(post),
    side_effects: data.side_effects.map((entry) => ({ what: entry.what, reversible: entry.reversible, danger: entry.danger })),
    ...(data.executable ? { executable: { path_pattern: data.executable.path_pattern, sha384: data.executable.sha384 } } : {}),
    open_read_only: open,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

const where = (path: readonly PropertyKey[]) => (path.length ? path.map(String).join(".") : "adapter");

/**
 * Checks an adapter read from a file or anywhere else. Returns every problem found, or a frozen adapter holding only
 * the fields this contract knows, with a sha384 digest. Unknown top-level fields are listed in `ignored`.
 */
export function checkAdapter(input: unknown): AdapterCheck {
  const parsed = adapterSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((issue) => `${where(issue.path)}: ${issue.message}`) };
  const problems = crossCheck(parsed.data);
  if (problems.length) return { ok: false, problems };
  const adapter = normalise(parsed.data);
  const digest = createHash("sha384").update(JSON.stringify(adapter)).digest("hex");
  const ignored = Object.keys(parsed.data).filter((key) => !KNOWN_FIELDS.has(key)).sort();
  return { ok: true, adapter: deepFreeze({ ...adapter, digest }), ignored: Object.freeze(ignored) };
}

/** The first route, in the adapter's order, that the runner says it can use now. `undefined` when none can. */
export function firstRoute(adapter: Adapter, available: ReadonlySet<RouteKind>): Route | undefined {
  return adapter.routes.find((entry) => available.has(entry.kind));
}

/**
 * What policy does with an adapter's side effects: the highest danger decides (low allows, medium asks, high
 * refuses), and anything that cannot be undone asks at least. A risky step goes to the person; nothing is bypassed.
 */
export function sideEffectDecision(adapter: Adapter): AdapterDecision {
  let decision: AdapterDecision = "allow";
  for (const effect of adapter.side_effects) {
    if (effect.danger === "high") return "refuse";
    if (effect.danger === "medium" || !effect.reversible) decision = "ask";
  }
  return decision;
}
