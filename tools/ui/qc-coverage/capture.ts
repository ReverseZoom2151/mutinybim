/**
 * Records a QC run's looks for the coverage report (#3523): one Showcase sheet, light and dark, at two
 * widths, with a screenshot, the accessibility tree and the scroll areas at each look, then one last
 * tree read with no screenshot, to catch anything that opened after the last capture. It only looks:
 * no clicks, no typing, no scrolling.
 *
 * Start a disposable Showcase first (`npm run demo`, see the local runbook), then:
 *
 *   node --import tsx tools/ui/qc-coverage/capture.ts <path-to-chrome> <out-dir> [http://127.0.0.1:3197] [C-104]
 *
 * It writes `<out-dir>/run.json` and one PNG per look. Check the run with `cli.ts <out-dir>/run.json`.
 * This stands in for the QC runner proposed in #3447 until that lands; the run record is the same shape.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import type { AxNode, Look, QcRun, ScrollArea } from "./coverage";
import { SCAN_SCROLL_AREAS } from "./scan";

/** The looks: both themes at a desktop and a small laptop width, as #3447 plans. */
export const LOOKS = [
  { theme: "light", width: 1366 }, { theme: "light", width: 1024 },
  { theme: "dark", width: 1366 }, { theme: "dark", width: 1024 },
] as const;
/** The most tree nodes one look keeps. A bigger tree is cut and the report says so. */
export const NODE_LIMIT = 6000;
const HEIGHT = 900;

const targetsSchema = z.array(z.looseObject({ type: z.string(), title: z.string().optional(), url: z.string().optional(), webSocketDebuggerUrl: z.string().optional() }));
const answerSchema = z.looseObject({ id: z.number().optional(), result: z.unknown().optional(), error: z.looseObject({ message: z.string() }).optional() });
const axTreeSchema = z.looseObject({ nodes: z.array(z.looseObject({ nodeId: z.string() })) });
const evaluatedSchema = z.looseObject({ result: z.looseObject({ value: z.unknown().optional() }) });
const scrollAreasSchema: z.ZodType<ScrollArea[]> = z.array(z.looseObject({
  region: z.string(), label: z.string(), scrollHeight: z.number(), clientHeight: z.number(),
  scrollWidth: z.number().optional(), clientWidth: z.number().optional(), rows: z.number().optional(), rowsSeen: z.number().optional(),
}));
const shotSchema = z.looseObject({ data: z.string() });

/** A minimal DevTools protocol client over Node's own WebSocket, so nothing new is installed. */
async function connect(url: string) {
  const socket = new WebSocket(url);
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error(`Could not open ${url}.`)); });
  let next = 1;
  const waiting = new Map<number, { ok: (value: unknown) => void; fail: (error: Error) => void }>();
  socket.onmessage = (event) => {
    const parsed = answerSchema.safeParse(JSON.parse(String(event.data)));
    if (!parsed.success || parsed.data.id === undefined) return;
    const call = waiting.get(parsed.data.id);
    waiting.delete(parsed.data.id);
    if (parsed.data.error) call?.fail(new Error(parsed.data.error.message));
    else call?.ok(parsed.data.result);
  };
  return {
    send(method: string, params: object = {}): Promise<unknown> {
      const id = next++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((ok, fail) => waiting.set(id, { ok, fail }));
    },
    close: () => socket.close(),
  };
}
type Cdp = Awaited<ReturnType<typeof connect>>;

const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Keeps the nodes a person can perceive (drops ignored nodes and inline text boxes), up to the limit. */
function keep(nodes: readonly AxNode[]): { nodes: AxNode[]; notWalked: string[] } {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const root = nodes.find((node) => node.parentId === undefined);
  if (!root) return { nodes: [], notWalked: [] };
  const kept: AxNode[] = [];
  const notWalked: string[] = [];
  const visible = (node: AxNode): string[] => (node.childIds ?? []).flatMap((id) => {
    const child = byId.get(id);
    if (!child || child.role?.value === "InlineTextBox") return [];
    return child.ignored ? visible(child) : [id];
  });
  // Breadth first, so a cut drops the deepest nodes and names the node where it stopped.
  const queue: { node: AxNode; parentId?: string }[] = [{ node: root }];
  while (queue.length > 0) {
    const { node, parentId } = queue.shift()!;
    const childIds = visible(node);
    const roomy = kept.length + queue.length + childIds.length < NODE_LIMIT;
    kept.push({
      nodeId: node.nodeId,
      ...(node.role ? { role: { value: node.role.value } } : {}),
      ...(node.name && node.name.value !== "" ? { name: { value: node.name.value } } : {}),
      ...(node.properties?.some((p) => p.name === "expanded") ? { properties: node.properties.filter((p) => p.name === "expanded").map((p) => ({ name: p.name, value: { value: p.value?.value } })) } : {}),
      ...(parentId !== undefined ? { parentId } : {}),
      ...(roomy && childIds.length > 0 ? { childIds } : {}),
    });
    if (!roomy && childIds.length > 0) notWalked.push(node.nodeId);
    if (roomy) for (const id of childIds) queue.push({ node: byId.get(id)!, parentId: node.nodeId });
  }
  return { nodes: kept, notWalked };
}

/** Text the editor shows while it is still loading something. */
const BUSY = /^(Loading|Connecting|Checking)\b/i;

/**
 * Waits until the page has stopped changing: the tree the same size three reads running, nothing
 * saying it is still loading, and the header saying the model is saved. False after two minutes.
 */
async function settle(cdp: Cdp): Promise<boolean> {
  let last = -1, same = 0;
  for (let tries = 0; tries < 120; tries++) {
    await pause(1000);
    const nodes = axTreeSchema.parse(await cdp.send("Accessibility.getFullAXTree")).nodes as AxNode[];
    const saved = evaluatedSchema.safeParse(await cdp.send("Runtime.evaluate", { expression: "document.body?.innerText.includes('All changes saved') ?? false", returnByValue: true }));
    const busy = nodes.some((node) => !node.ignored && typeof node.name?.value === "string" && BUSY.test(node.name.value.trim()));
    same = !busy && saved.success && saved.data.result.value === true && nodes.length === last ? same + 1 : 0;
    last = nodes.length;
    if (same >= 2) return true;
  }
  return false;
}

async function look(cdp: Cdp, id: string, theme: string, width: number, shotFile: string | null, out: string): Promise<Look> {
  const raw = axTreeSchema.parse(await cdp.send("Accessibility.getFullAXTree")).nodes as AxNode[];
  const tree = keep(raw);
  const scanned = evaluatedSchema.parse(await cdp.send("Runtime.evaluate", { expression: `(${SCAN_SCROLL_AREAS})()`, returnByValue: true }));
  const scrollAreas = scrollAreasSchema.parse(scanned.result.value);
  let screenshot: string | null = null;
  if (shotFile) {
    const shot = shotSchema.parse(await cdp.send("Page.captureScreenshot", { format: "png" }));
    const bytes = Buffer.from(shot.data, "base64");
    await writeFile(path.join(out, shotFile), bytes);
    screenshot = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  }
  return { id, theme, width, screenshot, tree: { nodes: tree.nodes, nodeLimit: NODE_LIMIT, notWalked: tree.notWalked }, scrollAreas };
}

async function capture(chrome: string, out: string, base: string, sheet: string) {
  await mkdir(out, { recursive: true });
  const temp = await mkdtemp(path.join(tmpdir(), "mutiny-qc-coverage-"));
  const browser = spawn(chrome, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0",
    `--window-size=1366,${HEIGHT}`, `--user-data-dir=${path.join(temp, "profile")}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  try {
    let port = "";
    for (let tries = 0; !port && tries < 100; tries++) {
      await pause(200);
      port = (await readFile(path.join(temp, "profile", "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]?.trim() ?? "";
    }
    if (!port) throw new Error("The browser did not open its debugging port.");
    const list = async () => targetsSchema.parse(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json());
    const page = (await list()).find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) throw new Error("The browser has no page to drive.");
    const cdp = await connect(page.webSocketDebuggerUrl);
    const looks: Look[] = [];
    try {
      await cdp.send("Page.enable");
      await cdp.send("Accessibility.enable");
      const url = `${base}/m/showcase-demo?view=sheet&sheet=${encodeURIComponent(sheet)}`;
      for (const { theme, width } of LOOKS) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
        await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
        await cdp.send("Page.navigate", { url });
        if (!(await settle(cdp))) console.log(`The page was still changing after two minutes (${theme}, ${width} px); captured as it was.`);
        const id = `${theme} ${width}`;
        looks.push(await look(cdp, id, theme, width, `${theme}-${width}.png`, out));
        console.log(`Captured ${id}.`);
      }
      // One last read, no screenshot: anything new here opened after the last capture.
      await pause(2000);
      const last = LOOKS[LOOKS.length - 1]!;
      looks.push(await look(cdp, `${last.theme} ${last.width} after`, last.theme, last.width, null, out));
    } finally {
      cdp.close();
    }
    const windows = (await list()).filter((t) => t.type === "page").map((t) => ({ title: t.title ?? "", ...(t.url ? { url: t.url } : {}), captured: t.webSocketDebuggerUrl === page.webSocketDebuggerUrl }));
    const run: QcRun = { sheet, looks, windows };
    await writeFile(path.join(out, "run.json"), `${JSON.stringify(run)}\n`);
    console.log(`Wrote run.json: ${looks.length} looks, ${windows.length} window${windows.length === 1 ? "" : "s"}.`);
  } finally {
    browser.kill();
    await pause(500);
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [chrome, out, base = "http://127.0.0.1:3197", sheet = "C-104"] = process.argv.slice(2);
  if (!chrome || !out) throw new Error("Run node --import tsx tools/ui/qc-coverage/capture.ts <path-to-chrome> <out-dir> [dev server URL] [sheet].");
  capture(chrome, out, base.replace(/\/$/, ""), sheet).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
