/**
 * @jest-environment node
 *
 * The offline accessibility tree check (#3524): what fails, what only warns, and that a damaged
 * file is reported as unreadable (exit 2), never as a clean tree.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { compact, SCREENS } from "../capture";
import { checkTree, exitCode, formatFinding, readTree, type AxNode, type SavedTree } from "../check";
import { checkFiles, TREES_DIR } from "../cli";

const node = (nodeId: string, role: string, name: string, parentId: string | undefined, childIds: string[] = [], extra: Partial<AxNode> = {}): AxNode => ({
  nodeId, role: { type: "role", value: role }, ...(name ? { name: { type: "computedString", value: name } } : {}),
  ...(parentId ? { parentId } : {}), ...(childIds.length ? { childIds } : {}), ...extra,
});

/** A small page: a named toolbar holding two buttons. */
function page(buttons: AxNode[]): SavedTree {
  const nodes = [
    node("1", "RootWebArea", "Editor", undefined, ["2"]),
    node("2", "toolbar", "Model tools", "1", buttons.map((b) => b.nodeId)),
    ...buttons,
  ];
  return { screen: "toolbar", nodeCount: nodes.length, nodes };
}

describe("checkTree", () => {
  it("passes a toolbar whose buttons all have names", () => {
    const findings = checkTree(page([node("3", "button", "Undo", "2"), node("4", "button", "Redo", "2")]));
    expect(findings).toEqual([]);
    expect(exitCode(findings, 0)).toBe(0);
  });

  it("fails a button with no name and names the screen, the role and the nearest named ancestor", () => {
    const findings = checkTree(page([node("3", "button", "Undo", "2"), node("4", "button", "", "2")]));
    expect(findings).toEqual([expect.objectContaining({ severity: "fail", rule: "unnamed-control", screen: "toolbar", role: "button", near: 'toolbar "Model tools"' })]);
    expect(formatFinding(findings[0]!)).toBe('FAIL toolbar: A button has no name. (button, inside toolbar "Model tools") [unnamed-control]');
    expect(exitCode(findings, 0)).toBe(1);
  });

  it("treats a name of only spaces as no name, and skips ignored nodes", () => {
    const findings = checkTree(page([node("3", "button", "  ", "2"), node("4", "button", "", "2", [], { ignored: true })]));
    expect(findings.map((f) => f.rule)).toEqual(["unnamed-control"]);
  });

  it("does not count a roleless lone node as a screen", () => {
    expect(checkTree({ nodes: [{ nodeId: "1" }] })).toContainEqual(expect.objectContaining({ severity: "fail", rule: "invalid-tree" }));
  });

  it("fails the real focusable Suggestions listbox if it loses its name", async () => {
    const read = readTree(await readFile(path.join(TREES_DIR, "find-a-tool.json"), "utf8"), "find-a-tool.json");
    if (!read.ok) throw new Error(read.reason);
    const list = read.tree.nodes.find(n => n.role?.value === "listbox" && n.name?.value === "Suggestions");
    expect(list?.properties).toContainEqual(expect.objectContaining({ name: "focusable", value: expect.objectContaining({ value: true }) }));
    const nodes = read.tree.nodes.map(n => n === list ? { ...n, name: { value: "" } } : n);
    expect(checkTree({ ...read.tree, nodes })).toContainEqual(expect.objectContaining({ severity: "fail", rule: "unnamed-control", role: "listbox" }));
  });

  it("fails an empty tree", () => {
    const findings = checkTree({ nodes: [node("1", "RootWebArea", "Editor", undefined)] }, "plan");
    expect(findings).toEqual([expect.objectContaining({ severity: "fail", rule: "empty-tree", screen: "plan" })]);
    expect(checkTree({ nodes: [] }, "plan").map((f) => f.rule)).toEqual(["empty-tree"]);
  });

  it("fails a tree that was cut short: fewer nodes than the capture wrote, or children that are missing", () => {
    const whole = page([node("3", "button", "Undo", "2"), node("4", "button", "Redo", "2")]);
    const cut = { ...whole, nodes: whole.nodes.slice(0, 3) };
    const findings = checkTree(cut);
    expect(findings.map((f) => f.rule)).toEqual(["cut-short", "cut-short"]);
    expect(findings[1]!.message).toContain("4");
    expect(exitCode(findings, 0)).toBe(1);
  });

  it("warns, without failing, on siblings with the same role and name, seen through ignored wrappers", () => {
    const tree: SavedTree = { nodes: [
      node("1", "RootWebArea", "Editor", undefined, ["2"]),
      node("2", "toolbar", "Model tools", "1", ["3", "5"]),
      node("3", "generic", "", "2", ["4"], { ignored: true }),
      node("4", "button", "Delete", "3"),
      node("5", "button", "Delete", "2"),
    ] };
    const findings = checkTree(tree, "plan");
    expect(findings).toEqual([expect.objectContaining({ severity: "warn", rule: "duplicate-name", role: "button", near: 'toolbar "Model tools"' })]);
    expect(exitCode(findings, 0)).toBe(0);
  });

  it("warns on a toggle that does not say whether it is on, and accepts one that does", () => {
    const checked = { properties: [{ name: "checked", value: { type: "tristate", value: "false" } }] };
    const findings = checkTree(page([node("3", "switch", "Snap", "2"), node("4", "checkbox", "Grid", "2", [], checked)]));
    expect(findings).toEqual([expect.objectContaining({ severity: "warn", rule: "toggle-without-state", role: "switch" })]);
  });

  it("matches Chrome's own role names for native controls whatever their case", () => {
    const select = { role: { type: "internalRole", value: "ComboBoxSelect" } };
    expect(checkTree(page([node("3", "x", "", "2", [], select)])).map((f) => `${f.rule} ${f.role}`)).toEqual(["unnamed-control comboboxselect"]);
  });
});

describe("readTree", () => {
  it("refuses text that is not JSON instead of reading it as an empty tree", () => {
    const read = readTree('{"nodes": [', "plan.json");
    expect(read).toEqual({ ok: false, reason: expect.stringContaining("plan.json is not JSON") });
  });

  it("refuses JSON that is not a saved tree", () => {
    expect(readTree('{"nodes": {}}', "plan.json")).toEqual({ ok: false, reason: expect.stringContaining("nodes") });
    expect(readTree('{"nodes": [{"role": "button"}]}', "plan.json")).toEqual({ ok: false, reason: expect.stringContaining("nodeId") });
    expect(readTree("[]", "plan.json").ok).toBe(false);
  });

  it("reads Chrome's raw answer, which has no screen or node count", () => {
    const read = readTree(JSON.stringify({ nodes: page([node("3", "button", "Undo", "2")]).nodes }), "raw.json");
    expect(read.ok).toBe(true);
  });
});

describe("checkFiles and the exit codes", () => {
  let dir = "";
  beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "a11y-tree-")); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  const write = async (name: string, content: string) => {
    const file = path.join(dir, name);
    await writeFile(file, content);
    return file;
  };

  it("gives 0 for clean trees, 1 for a failing finding and 2 for a damaged file, whatever else is clean", async () => {
    const clean = await write("clean.json", JSON.stringify(page([node("3", "button", "Undo", "2")])));
    const unnamed = await write("unnamed.json", JSON.stringify(page([node("3", "button", "", "2")])));
    const saved = await readFile(path.join(TREES_DIR, "plan.json"), "utf8");
    const damaged = await write("damaged.json", saved.slice(0, Math.floor(saved.length / 2)));

    expect((await checkFiles([clean])).code).toBe(0);
    expect((await checkFiles([clean, unnamed])).code).toBe(1);
    const broken = await checkFiles([clean, unnamed, damaged]);
    expect(broken.code).toBe(2);
    expect(broken.lines).toContainEqual(expect.stringMatching(/^UNREADABLE damaged\.json is not JSON/));
    expect(broken.lines.at(-1)).toBe("3 trees: 1 failing, 0 warnings, 1 unreadable.");
    expect((await checkFiles([path.join(dir, "missing.json")])).code).toBe(2);
  });

  it("exits 2 from the command line for a damaged file", async () => {
    const damaged = await write("cut.json", '{"format":"mutiny-ax-tree","nodes":[{"nodeId":"1"');
    const cli = path.join(TREES_DIR, "..", "cli.ts");
    const run = promisify(execFile)(process.execPath, ["--import", "tsx", cli, damaged], { cwd: path.join(TREES_DIR, "../../../.."), timeout: 60_000 });
    await expect(run).rejects.toMatchObject({ code: 2, stdout: expect.stringContaining("UNREADABLE cut.json") });
  }, 70_000);
});

describe("compact", () => {
  it("refuses a missing reference before compacting can discard it", () => {
    const tree = page([node("3", "button", "Undo", "2")]);
    expect(() => compact(tree.nodes.slice(0, -1))).toThrow(/parent or child/);
  });

  it.each([
    [node("1", "toolbar", "Tools", undefined), node("1", "button", "Lost", "1")],
    [node("1", "toolbar", "Tools", undefined), node("2", "button", "Lost", "1")],
    [node("1", "toolbar", "Tools", undefined), node("2", "none", "", "2", ["2"], { ignored: true })],
  ])("refuses duplicate ids, one-way links and detached cycles", (...nodes) => {
    expect(() => compact(nodes)).toThrow();
    expect(checkTree({ nodes })).toContainEqual(expect.objectContaining({ severity: "fail", rule: "invalid-tree" }));
  });

  it("drops ignored wrappers and inline text boxes, joining each kept node to its nearest kept ancestor", () => {
    const nodes = compact([
      node("1", "RootWebArea", "Editor", undefined, ["2"]),
      node("2", "none", "", "1", ["3"], { ignored: true }),
      node("3", "button", "Undo", "2", ["4"]),
      node("4", "InlineTextBox", "Undo", "3"),
    ]);
    expect(nodes.map((n) => [n.nodeId, n.parentId, n.childIds])).toEqual([["1", undefined, ["3"]], ["3", "1", undefined]]);
  });
});

describe("the saved editor screens", () => {
  it.each(SCREENS.map((s) => s.screen))("%s is saved, complete, and has no unnamed control", async (screen) => {
    const file = path.join(TREES_DIR, `${screen}.json`);
    expect(existsSync(file)).toBe(true);
    const read = readTree(await readFile(file, "utf8"), `${screen}.json`);
    if (!read.ok) throw new Error(read.reason);
    expect(read.tree.screen).toBe(screen);
    expect(read.tree.nodes.length).toBeGreaterThan(50);
    expect(checkTree(read.tree).filter((f) => f.severity === "fail").map(formatFinding)).toEqual([]);
  });
});
