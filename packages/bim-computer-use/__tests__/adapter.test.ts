/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The app adapter contract (#3527): checked data only. No program is started and no file is read here.

import { checkAdapter, firstRoute, sideEffectDecision, type Adapter } from "../src/adapter";

const DIGEST = "a".repeat(96);

/** A made-up viewer that can export IFC headlessly, or be driven on screen as a last resort. */
function example(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "example-ifc-viewer",
    app: "Example IFC Viewer",
    inputs: [{ name: "model", extension: ".ifc" }],
    outputs: [{ name: "report", extension: ".ifc" }],
    preconditions: [
      { kind: "input_exists", input: "model" },
      { kind: "input_not_open", input: "model" },
      { kind: "app_version", versions: ["4.2", "4.3"] },
    ],
    routes: [
      { kind: "cli", args: ["--headless", "--open", "{copy:model}", "--export={output:report}"] },
      { kind: "file", format: "ifc", direction: "read" },
      { kind: "screen", args: ["{copy:model}"] },
    ],
    postconditions: [
      { kind: "exists", output: "report" },
      { kind: "newer_than_run_start", output: "report" },
      { kind: "min_bytes", output: "report", bytes: 512 },
      { kind: "parses", output: "report", as: "ifc" },
    ],
    side_effects: [{ what: "temp files", reversible: true, danger: "low" }],
    executable: { path_pattern: "C:\\Program Files\\Example\\*\\viewer.exe", sha384: DIGEST },
    open_read_only: { method: "disposable_copy" },
    ...overrides,
  };
}

function checked(overrides: Record<string, unknown> = {}): Adapter {
  const result = checkAdapter(example(overrides));
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.adapter;
}

const problems = (overrides: Record<string, unknown>): string => {
  const result = checkAdapter(example(overrides));
  return result.ok ? "" : result.problems.join("\n");
};

describe("app adapter contract", () => {
  it("accepts the example, frozen, with a stable sha384 digest", () => {
    const result = checkAdapter(example());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.adapter.digest).toMatch(/^[0-9a-f]{96}$/);
    expect(Object.isFrozen(result.adapter) && Object.isFrozen(result.adapter.routes) && Object.isFrozen(result.adapter.routes[0])).toBe(true);
    const again = checkAdapter(example());
    expect(again.ok && again.adapter.digest).toBe(result.adapter.digest);
    const other = checkAdapter(example({ app: "Another viewer" }));
    expect(other.ok && other.adapter.digest).not.toBe(result.adapter.digest);
  });

  it("drops unknown fields, so no adapter field can add an owned process or approval", () => {
    const result = checkAdapter(example({ owned_processes: [{ pid: 4 }], approved: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ignored).toEqual(["approved", "owned_processes"]);
    expect(Object.keys(result.adapter)).not.toContain("owned_processes");
    expect(Object.keys(result.adapter)).not.toContain("approved");
    const nested = checkAdapter(example({ routes: [{ kind: "file", format: "ifc", direction: "read", shell: true }], executable: undefined, preconditions: [{ kind: "input_exists", input: "model" }] }));
    expect(nested.ok && nested.adapter.routes[0]).toEqual({ kind: "file", format: "ifc", direction: "read" });
  });

  it("keeps the route order cli, file, screen, each once", () => {
    const [cli, file, screen] = example().routes as unknown[];
    expect(problems({ routes: [screen, cli] })).toMatch(/order is cli, then file, then screen/);
    expect(problems({ routes: [file, file] })).toMatch(/each kind may appear once/);
    expect(problems({ routes: [cli, screen] })).toBe("");
    expect(problems({ routes: [] })).toMatch(/routes/);
    expect(problems({ routes: [{ kind: "api", args: [] }] })).toMatch(/routes/);
  });

  it("picks the first route the runner can use, and none when none can", () => {
    const adapter = checked();
    expect(firstRoute(adapter, new Set(["cli", "file", "screen"]))?.kind).toBe("cli");
    expect(firstRoute(adapter, new Set(["screen", "file"]))?.kind).toBe("file");
    expect(firstRoute(adapter, new Set(["screen"]))?.kind).toBe("screen");
    expect(firstRoute(adapter, new Set())).toBeUndefined();
  });

  it("checks every output from outside the app, and has no postcondition for the app's own message", () => {
    expect(problems({ postconditions: [{ kind: "exists", output: "report" }] })).toMatch(/output report needs newer_than_run_start/);
    expect(problems({ postconditions: [{ kind: "newer_than_run_start", output: "report" }] })).toMatch(/output report needs exists/);
    expect(problems({ postconditions: [{ kind: "app_message", text: "Exported" }] })).toMatch(/postconditions/);
    expect(problems({ postconditions: [...(example().postconditions as unknown[]), { kind: "exists", output: "log" }] })).toMatch(/log is not a declared output/);
    expect(problems({ outputs: [] })).toMatch(/outputs/);
  });

  it("never names an output that is also an input, or two files with one name", () => {
    expect(problems({ outputs: [{ name: "model", extension: ".ifc" }], postconditions: [{ kind: "exists", output: "model" }, { kind: "newer_than_run_start", output: "model" }] }))
      .toMatch(/model is also an input/);
    expect(problems({ inputs: [{ name: "model", extension: ".ifc" }, { name: "model", extension: ".ifc" }] })).toMatch(/two inputs share a name/);
  });

  it("needs input_exists for every input, and app_version when a route starts the app", () => {
    expect(problems({ preconditions: [{ kind: "app_version", versions: ["4.2"] }] })).toMatch(/input model needs input_exists/);
    expect(problems({ preconditions: [{ kind: "input_exists", input: "model" }] })).toMatch(/needs app_version/);
    expect(problems({ preconditions: [{ kind: "input_exists", input: "model" }, { kind: "input_not_open", input: "drawing" }, { kind: "app_version", versions: ["4.2"] }] }))
      .toMatch(/drawing is not a declared input/);
  });

  it("starts only an allow-listed program, by absolute path and sha384, never a shell", () => {
    const run = (path_pattern: string, sha384 = DIGEST) => problems({ executable: { path_pattern, sha384 } });
    expect(run("C:\\Program Files\\Example\\*\\viewer.exe")).toBe("");
    expect(run("/opt/example/bin/viewer")).toBe("");
    expect(run("viewer.exe")).toMatch(/absolute path/);
    expect(run("C:\\Windows\\System32\\cmd.exe")).toMatch(/shell or script host/);
    expect(run("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toMatch(/shell or script host/);
    expect(run("/bin/sh")).toMatch(/shell or script host/);
    expect(run("C:\\Example\\export.bat")).toMatch(/script, not a program/);
    expect(run("C:\\Example\\*.exe")).toMatch(/name the program exactly/);
    expect(run("C:\\Example\\v*\\viewer.exe")).toMatch(/one whole folder name/);
    expect(run("C:\\Example\\..\\Windows\\viewer.exe")).toMatch(/\.\. folder/);
    expect(run("%ProgramFiles%\\Example\\viewer.exe")).toMatch(/absolute path|variables/);
    expect(run("\\\\server\\share\\viewer.exe")).toMatch(/network path/);
    expect(run("C:\\Example\\viewer.exe", "b".repeat(64))).toMatch(/executable\.sha384/);
    expect(run("C:\\Example\\viewer.exe", "A".repeat(96))).toMatch(/executable\.sha384/);
    expect(problems({ executable: undefined })).toMatch(/needs an executable/);
    expect(problems({ routes: [{ kind: "file", format: "ifc", direction: "read" }], preconditions: [{ kind: "input_exists", input: "model" }] })).toMatch(/only a cli or screen route starts a program/);
  });

  it("names files in arguments only through declared placeholders, and never an address", () => {
    const cli = (args: string[]) => problems({ routes: [{ kind: "cli", args }] });
    expect(cli(["--open", "{copy:model}", "--out", "{output:report}"])).toBe("");
    expect(cli(["--open", "{copy:drawing}"])).toMatch(/\{copy:drawing\} is not a declared input/);
    expect(cli(["--out={output:log}"])).toMatch(/\{output:log\} is not a declared output/);
    expect(cli(["{env:home}"])).toMatch(/\{env:home\} is not a known placeholder/);
    expect(cli(["{env:HOME}"])).toMatch(/unknown placeholder/);
    expect(cli(["{copy:model"])).toMatch(/unknown placeholder/);
    expect(cli(["--open", "C:\\Users\\someone\\project.ifc"])).toMatch(/may not name a path/);
    expect(cli(["--out=/tmp/x.ifc"])).toMatch(/may not name a path/);
    expect(cli(["--push", "http://127.0.0.1:3197/models/1"])).toMatch(/never writes into a MutinyBIM model/);
    expect(cli(["--open\n{copy:model}"])).toMatch(/control character/);
  });

  it("opens only the disposable copy, or passes the read-only flag on every route that starts the app", () => {
    expect(problems({ routes: [{ kind: "cli", args: ["{input:model}"] }] })).toMatch(/open \{copy:model\}, never the original/);
    const flagged = {
      open_read_only: { method: "read_only_flag", flag: "--read-only" },
      routes: [{ kind: "cli", args: ["--read-only", "{input:model}", "{output:report}"] }, { kind: "screen", args: ["{input:model}"] }],
    };
    expect(problems(flagged)).toMatch(/routes\.screen: the read-only flag --read-only is missing/);
    expect(problems({ ...flagged, routes: [flagged.routes[0]] })).toBe("");
    expect(problems({ open_read_only: { method: "save_and_hope" } })).toMatch(/open_read_only/);
    expect(problems({ open_read_only: undefined })).toMatch(/open_read_only/);
  });

  it("lets the highest side-effect danger decide, and asks for anything irreversible", () => {
    const decide = (side_effects: unknown[]) => sideEffectDecision(checked({ side_effects }));
    expect(decide([])).toBe("allow");
    expect(decide([{ what: "temp files", reversible: true, danger: "low" }])).toBe("allow");
    expect(decide([{ what: "recent files list", reversible: false, danger: "low" }])).toBe("ask");
    expect(decide([{ what: "app settings", reversible: true, danger: "medium" }])).toBe("ask");
    expect(decide([{ what: "temp files", reversible: true, danger: "low" }, { what: "licence server", reversible: true, danger: "high" }])).toBe("refuse");
    expect(problems({ side_effects: [{ what: "settings", reversible: true, danger: "none" }] })).toMatch(/side_effects/);
    expect(problems({ side_effects: [{ what: "settings", danger: "low" }] })).toMatch(/side_effects/);
  });

  it("refuses what is not an adapter at all, with problems and no throw", () => {
    for (const value of [null, undefined, 3, "adapter", [], {}]) {
      const result = checkAdapter(value);
      expect(result.ok).toBe(false);
      expect(result.ok ? [] : result.problems.length).toBeGreaterThan(0);
    }
    expect(problems({ id: "Example Viewer" })).toMatch(/^id:/m);
  });
});
