import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, runCli } from "../cli";
import { computeCoverage, gradeByCoverage, readRun, regionsOf, type CheckResult, type QcRun } from "../coverage";
import { SCAN_SCROLL_AREAS } from "../scan";

const FIXTURES = path.join(__dirname, "fixtures");

async function fixture(name: string): Promise<QcRun> {
  const read = readRun(await readFile(path.join(FIXTURES, name), "utf8"), name);
  if (!read.ok) throw new Error(read.reason);
  return read.run;
}

describe("QC coverage (#3523)", () => {
  it("reports a long scroll list as partly seen, with its row counts", async () => {
    const coverage = computeCoverage(await fixture("long-list.json"));
    const browser = coverage.regions.find((r) => r.region === 'complementary "Browser"');
    expect(browser).toEqual({
      region: 'complementary "Browser"',
      status: "partly_seen",
      captured: ["light 1366"],
      reasons: ['light 1366: list "Sheets": 240 rows, 40 seen'],
    });
    // A scroll area that fits is no gap.
    expect(coverage.regions.find((r) => r.region === "main")?.status).toBe("seen");
    expect(coverage.regions.find((r) => r.region === "banner")?.status).toBe("seen");
    expect(coverage.summary).toBe("Coverage: 2 of 3 regions fully checked; 1 partly seen.");
  });

  it("reports where the tree walk stopped, and a collapsed panel", async () => {
    const coverage = computeCoverage(await fixture("truncated-tree.json"));
    const status = Object.fromEntries(coverage.regions.map((r) => [r.region, [r.status, ...r.reasons]]));
    expect(status).toEqual({
      'toolbar "Model tools"': ["partly_seen", "dark 1024: subtree not walked below 1 node"],
      'complementary "Properties"': ["partly_seen", "dark 1024: subtree not walked: 2 nodes missing"],
      'complementary "Layers"': ["partly_seen", "dark 1024: collapsed"],
    });
    expect(coverage.summary).toBe("Coverage: 0 of 3 regions fully checked; 3 partly seen.");
  });

  it("reports a dialog that opened after the last capture as not seen, and a new window", async () => {
    const coverage = computeCoverage(await fixture("late-dialog.json"));
    expect(coverage.regions).toEqual([
      { region: "main", status: "seen", captured: ["light 1366"], reasons: [] },
      { region: 'dialog "Issue drawings"', status: "not_seen", captured: [], reasons: ["appeared (light 1366 after) and no capture holds it"] },
      { region: 'window "Print preview"', status: "not_seen", captured: [], reasons: ["appeared (opened during the run) and no capture holds it"] },
    ]);
    expect(coverage.notRun).toEqual(["contrast not checked: no screenshot at 1366 px (light)"]);
    expect(coverage.summary).toBe("Coverage: 1 of 3 regions fully checked; 2 not seen; 1 check not run.");
  });

  it("calls a region seen only when every captured look saw all of it", () => {
    const tree = { nodes: [{ nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] }, { nodeId: "2", parentId: "1", role: { value: "navigation" }, name: { value: "Sheets" } }] };
    const coverage = computeCoverage({
      looks: [
        { id: "light 1366", theme: "light", width: 1366, screenshot: "a", tree },
        { id: "dark 1024", theme: "dark", width: 1024, screenshot: "b", tree, scrollAreas: [{ region: 'navigation "Sheets"', label: "list", scrollHeight: 900, clientHeight: 300 }] },
      ],
    });
    expect(coverage.regions[0]).toEqual({
      region: 'navigation "Sheets"', status: "partly_seen", captured: ["light 1366", "dark 1024"], reasons: ["dark 1024: list: scrolls, 33% of its height seen"],
    });
  });

  it("reports an area that scrolls sideways", () => {
    const coverage = computeCoverage({
      looks: [{ id: "light 1024", theme: "light", width: 1024, screenshot: "a", tree: { nodes: [] }, scrollAreas: [{ region: 'toolbar "Model tools"', label: "toolbar", scrollHeight: 40, clientHeight: 40, scrollWidth: 1500, clientWidth: 1000 }] }],
    });
    expect(coverage.regions[0]?.reasons).toEqual(["light 1024: toolbar: scrolls sideways, 66% of its width seen"]);
  });

  it("makes named panels and dialogs inside the main area their own regions, and tells same-named regions apart", () => {
    const regions = regionsOf({
      id: "x", theme: "light", width: 1366, screenshot: "a",
      tree: {
        nodes: [
          { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "5", "6"] },
          { nodeId: "2", parentId: "1", role: { value: "main" }, childIds: ["3", "4"] },
          { nodeId: "3", parentId: "2", role: { value: "dialog" }, name: { value: "Rename" } },
          { nodeId: "4", parentId: "2", role: { value: "toolbar" }, name: { value: "Inside main" } },
          { nodeId: "5", parentId: "1", role: { value: "complementary" }, name: { value: "Panel" }, childIds: ["7"] },
          { nodeId: "7", parentId: "5", role: { value: "toolbar" }, name: { value: "Inside a panel" } },
          { nodeId: "6", parentId: "1", role: { value: "complementary" }, name: { value: "Panel" } },
        ],
      },
    });
    // A toolbar inside a side panel is part of the panel; inside the page-level main area it is its own region.
    expect([...regions.keys()]).toEqual(["main", 'dialog "Rename"', 'toolbar "Inside main"', 'complementary "Panel"', 'complementary "Panel" #2']);
  });

  it("turns an absence pass on a region not fully seen into unknown, and keeps failures", async () => {
    const coverage = computeCoverage(await fixture("long-list.json"));
    const results: CheckResult[] = [
      { check: "unnamed-control", kind: "absence", region: 'complementary "Browser"', result: "pass" },
      { check: "unnamed-control", kind: "absence", region: "banner", result: "pass" },
      { check: "unnamed-control", kind: "absence", region: 'complementary "Browser"', result: "fail", message: "A button has no name." },
      { check: "contrast", kind: "measure", region: 'complementary "Browser"', result: "pass" },
      { check: "page-errors", kind: "absence", result: "pass" },
    ];
    expect(gradeByCoverage(results, coverage).map((r) => r.result)).toEqual(["unknown", "pass", "fail", "pass", "unknown"]);
    expect(gradeByCoverage(results, coverage)[0]?.message).toBe('Unknown: complementary "Browser" was partly seen.');
  });

  it("says a run that looked at nothing looked at nothing", () => {
    expect(computeCoverage({ looks: [] }).summary).toBe("Coverage: 0 of 0 regions fully checked; nothing was looked at.");
  });

  it("refuses a damaged run record instead of reading it as fully covered", async () => {
    const text = await readFile(path.join(FIXTURES, "long-list.json"), "utf8");
    expect(readRun(text.slice(0, text.length / 2), "half.json")).toMatchObject({ ok: false, reason: expect.stringContaining("half.json is not JSON") });
    expect(readRun('{"looks":[{"id":"x"}]}', "bad.json")).toMatchObject({ ok: false, reason: expect.stringContaining("bad.json is not a QC run record: looks.0.theme") });
  });
});

describe("QC coverage command line", () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "qc-coverage-")); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("prints the summary and each gap, and adds coverage next to the report's findings", async () => {
    const report = path.join(dir, "report.json"), out = path.join(dir, "out.json");
    await writeFile(report, JSON.stringify({ outcome: "pass", findings: [], results: [{ check: "unnamed-control", kind: "absence", region: 'complementary "Browser"', result: "pass" }] }));
    const { lines, code } = await runCli({ run: path.join(FIXTURES, "long-list.json"), report, out });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "Coverage: 2 of 3 regions fully checked; 1 partly seen.",
      'partly seen complementary "Browser": light 1366: list "Sheets": 240 rows, 40 seen',
      "1 absence check changed from pass to unknown.",
      "Wrote out.json.",
    ]);
    const written = JSON.parse(await readFile(out, "utf8"));
    expect(written.findings).toEqual([]);
    expect(written.outcome).toBe("pass");
    expect(written.results[0].result).toBe("unknown");
    expect(written.coverage.fullyChecked).toBe(2);
    expect(written.coverage.regions).toHaveLength(3);
  });

  it("fails with --require-full when coverage is incomplete, and passes when complete", async () => {
    expect((await runCli({ run: path.join(FIXTURES, "late-dialog.json"), requireFull: true })).code).toBe(1);
    const full = path.join(dir, "full.json");
    await writeFile(full, JSON.stringify({ looks: [{ id: "a", theme: "light", width: 1366, screenshot: "c", tree: { nodes: [{ nodeId: "1", role: { value: "main" } }] } }] }));
    expect(await runCli({ run: full, requireFull: true })).toEqual({ lines: ["Coverage: 1 of 1 region fully checked."], code: 0 });
  });

  it("exits 2 for a file it cannot read, never 0", async () => {
    const bad = path.join(dir, "bad.json");
    await writeFile(bad, "{ not json");
    expect((await runCli({ run: bad })).code).toBe(2);
    expect((await runCli({ run: path.join(dir, "missing.json") })).code).toBe(2);
    const notReport = path.join(dir, "not-report.json");
    await writeFile(notReport, JSON.stringify({ outcome: "pass" }));
    expect((await runCli({ run: path.join(FIXTURES, "long-list.json"), report: notReport, out: path.join(dir, "o.json") })).code).toBe(2);
  });

  it("checks its arguments", () => {
    expect(parseArgs(["run.json", "--require-full"])).toEqual({ run: "run.json", requireFull: true });
    expect(parseArgs(["run.json", "--report", "r.json"])).toBe("--report and --out go together.");
    expect(parseArgs([])).toMatch(/Give the run record/);
  });
});

describe("scroll area page script", () => {
  /** jsdom has no layout, so each element's box is set by hand from `data-box="top,height,scrollHeight,width,scrollWidth"`. */
  function layout(root: HTMLElement) {
    for (const el of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
      const [top = 0, height = 0, scroll = height, width = 0, scrollWide = width] = (el.dataset.box ?? "0,0").split(",").map(Number);
      Object.defineProperty(el, "clientHeight", { configurable: true, value: height });
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: scroll });
      Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWide });
      el.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) });
    }
  }
  const scan = () => new Function(`return (${SCAN_SCROLL_AREAS})();`)() as unknown[];

  afterEach(() => { document.body.innerHTML = ""; });

  it("measures a long list in a side panel by its rows, and names the panel's region", () => {
    const rows = Array.from({ length: 240 }, (_, i) => `<li data-box="${100 + i * 40},40">S-${i}</li>`).join("");
    document.body.innerHTML = `<aside aria-label="Browser"><ul aria-label="Sheets" style="overflow-y:auto" data-box="100,1600,9600">${rows}</ul></aside>`;
    layout(document.body);
    expect(scan()).toEqual([{ region: 'complementary "Browser"', label: 'list "Sheets"', scrollHeight: 9600, clientHeight: 1600, rows: 240, rowsSeen: 40 }]);
  });

  it("takes the row count a virtual list declares, and puts a list in a dialog in the dialog's region", () => {
    const rows = Array.from({ length: 12 }, (_, i) => `<div role="row" data-box="${i * 30},30">row</div>`).join("");
    document.body.innerHTML = `<main><div role="dialog" aria-labelledby="t"><h2 id="t">Pick a sheet</h2><div role="grid" aria-rowcount="500" style="overflow-y:scroll" data-box="0,300,15000">${rows}</div></div></main>`;
    layout(document.body);
    expect(scan()).toEqual([{ region: 'dialog "Pick a sheet"', label: "grid", scrollHeight: 15000, clientHeight: 300, rows: 500, rowsSeen: 10 }]);
  });

  it("gives a named panel inside the main area its own region, as the tree walk does", () => {
    document.body.innerHTML = `<main><aside aria-label="Browser"><nav aria-label="Inside"><div style="overflow-y:auto" data-box="0,100,400"></div></nav></aside></main>`;
    layout(document.body);
    expect(scan()).toEqual([{ region: 'complementary "Browser"', label: "div", scrollHeight: 400, clientHeight: 100 }]);
  });

  it("measures a toolbar that scrolls sideways", () => {
    document.body.innerHTML = `<div role="toolbar" aria-label="Model tools" style="overflow-x:auto" data-box="0,40,40,1000,1500"></div>`;
    layout(document.body);
    expect(scan()).toEqual([{ region: 'toolbar "Model tools"', label: 'toolbar "Model tools"', scrollHeight: 40, clientHeight: 40, scrollWidth: 1500, clientWidth: 1000 }]);
  });

  it("skips areas that do not scroll or hide their overflow", () => {
    document.body.innerHTML = `<main><div style="overflow-y:auto" data-box="0,300,300"></div><div style="overflow-y:hidden" data-box="0,300,900"></div></main>`;
    layout(document.body);
    expect(scan()).toEqual([]);
  });
});
