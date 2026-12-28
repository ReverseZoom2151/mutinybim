/**
 * Saves the editor's accessibility tree for a few fixed Showcase screens (#3524), so `cli.ts` can check
 * them offline. Jest's UI tests run in jsdom, which has no accessibility tree, so this runs Chrome
 * against a dev server instead, the way `tools/ui/check-drawing-length.mjs` does.
 *
 * Start a fresh, unopened Showcase first (`BIM_DEV_DISPOSABLE_QC=1 npm run demo`), then:
 *
 *   node --import tsx tools/ui/a11y-tree/capture.ts <path-to-chrome> [http://127.0.0.1:3095]
 *
 * It writes `trees/<screen>.json`. Only the disposable Showcase is captured, so no project data is kept.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { checkDemo, demoOrigin, readyForScreen } from "./capture-guard";
import { treeProblem, type AxNode } from "./check";

/** A fixed screen: where the editor opens, and the controls to press (found by role and name) before saving. */
export interface Screen {
  readonly screen: string;
  readonly query: string;
  readonly press?: readonly { readonly role: string; readonly name: string }[];
  /** Text to type into whatever has focus after pressing, such as a search box. */
  readonly type?: string;
}

/** The fixed screens: the Showcase editor in plan and in 3D, its Sheets tools, and its tool finder. */
export const SCREENS: readonly Screen[] = [
  { screen: "plan", query: "view=plan" },
  { screen: "3d", query: "view=3d" },
  { screen: "sheets-tools", query: "view=plan", press: [{ role: "button", name: "Sheets" }] },
  { screen: "find-a-tool", query: "view=plan", press: [{ role: "button", name: "Find a tool" }], type: "duct" },
];

/** Node fields worth keeping. Sources, DOM ids and inline text boxes only make the file larger. */
const KEPT_PROPERTIES = new Set(["checked", "pressed", "expanded", "selected", "disabled", "focusable", "haspopup", "invalid", "required"]);

/**
 * Keeps what a person or an agent can perceive: drops inline text boxes (line pieces of a text node)
 * and ignored nodes, joining each kept node to its nearest kept ancestor, and drops fields the checks
 * do not read. The root is always kept.
 */
export function compact(nodes: readonly AxNode[]): AxNode[] {
  const problem = treeProblem(nodes);
  if (problem) throw new Error(problem.message);
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const root = nodes.find((node) => node.parentId === undefined);
  const keep = (node: AxNode) => node === root || (!node.ignored && node.role?.value !== "InlineTextBox");
  const keptChildren = (node: AxNode, depth = 0): string[] => (node.childIds ?? []).flatMap((id) => {
    const child = byId.get(id);
    if (!child || depth > 256) return [];
    return keep(child) ? [id] : child.role?.value === "InlineTextBox" ? [] : keptChildren(child, depth + 1);
  });
  const keptParent = (node: AxNode): string | undefined => {
    let up = node.parentId === undefined ? undefined : byId.get(node.parentId);
    for (let depth = 0; up && !keep(up) && depth < 256; depth++) up = up.parentId === undefined ? undefined : byId.get(up.parentId);
    return up?.nodeId;
  };
  const result = nodes.filter(keep).map((node) => {
    const properties = node.properties?.filter((p) => KEPT_PROPERTIES.has(p.name)).map((p) => ({ name: p.name, value: { type: p.value?.type, value: p.value?.value } }));
    const childIds = keptChildren(node);
    const parentId = keptParent(node);
    return {
      nodeId: node.nodeId,
      ...(node.role ? { role: { type: node.role.type, value: node.role.value } } : {}),
      ...(node.name && node.name.value !== "" ? { name: { type: node.name.type, value: node.name.value } } : {}),
      ...(properties?.length ? { properties } : {}),
      ...(parentId !== undefined ? { parentId } : {}),
      ...(childIds.length ? { childIds } : {}),
    };
  });
  const compactProblem = treeProblem(result);
  if (compactProblem) throw new Error(compactProblem.message);
  return result;
}

const targetsSchema = z.array(z.looseObject({ type: z.string(), webSocketDebuggerUrl: z.string().optional() }));
const answerSchema = z.looseObject({ id: z.number().optional(), result: z.unknown().optional(), error: z.looseObject({ message: z.string() }).optional() });
const axTreeSchema = z.looseObject({ nodes: z.array(z.looseObject({ nodeId: z.string() })) });

/** A minimal DevTools protocol client over Node's own WebSocket. */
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

const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const typedNote = (screen: string) => {
  const found = SCREENS.find((s) => s.screen === screen);
  return found?.press?.length ? `, then ${found.press.map((p) => `press ${p.role} "${p.name}"`).join(", ")}${found.type ? `, type "${found.type}"` : ""}` : "";
};
const screenPress = (screen: string) => SCREENS.find((s) => s.screen === screen)?.press ?? [];
const queriedSchema = z.looseObject({ nodes: z.array(z.looseObject({ ignored: z.boolean().optional(), backendDOMNodeId: z.number().optional() })) });
const resolvedSchema = z.looseObject({ object: z.looseObject({ objectId: z.string() }) });

/**
 * The tree once the page has stopped changing: the same size three looks running and nothing still
 * says "Loading". Lazy panels and dialogs fill in after the header says the model is saved.
 */
async function settledTree(cdp: Awaited<ReturnType<typeof connect>>, screen: string, verify: () => Promise<void>) {
  let last = -1, same = 0;
  for (let tries = 0; tries < 60; tries++) {
    await verify();
    const answer = axTreeSchema.parse(await cdp.send("Accessibility.getFullAXTree"));
    const loading = (answer.nodes as AxNode[]).some((node) => typeof node.name?.value === "string" && /^Loading\b/.test(node.name.value));
    same = !loading && answer.nodes.length === last ? same + 1 : 0;
    last = answer.nodes.length;
    if (same >= 2) return answer;
    await pause(1000);
  }
  throw new Error(`The ${screen} screen kept changing for a minute.`);
}

/** Presses a control the way an agent would: found in the accessibility tree by role and name, not by pixel. */
async function press(cdp: Awaited<ReturnType<typeof connect>>, role: string, name: string, verify: () => Promise<void>) {
  const root = z.looseObject({ root: z.looseObject({ backendNodeId: z.number() }) }).parse(await cdp.send("DOM.getDocument", { depth: 0 }));
  const found = queriedSchema.parse(await cdp.send("Accessibility.queryAXTree", { backendNodeId: root.root.backendNodeId, accessibleName: name, role }));
  const matches = found.nodes.filter((node) => !node.ignored && node.backendDOMNodeId !== undefined);
  const target = matches.length === 1 ? matches[0] : null;
  if (!target) throw new Error(`No ${role} called "${name}" to press.`);
  const { object } = resolvedSchema.parse(await cdp.send("DOM.resolveNode", { backendNodeId: target.backendDOMNodeId }));
  await verify();
  const answer = await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId, returnByValue: true,
    functionDeclaration: `function () {
      if (!this.isConnected || this.tagName !== 'BUTTON' || this.disabled || !this.getClientRects().length ||
          this.closest('[data-mutiny-approval-control],form,[role="dialog"],[role="alertdialog"]')) return false;
      this.click();
      return true;
    }`,
  });
  if (!z.object({ result: z.object({ value: z.literal(true) }) }).safeParse(answer).success) throw new Error("The tool control is unavailable.");
  await pause(1500);
}

/** Keep the guarded path identical for offline simulations and for the local CLI. */
export async function captureScreen(cdp: Awaited<ReturnType<typeof connect>>, base: string, run: string, screen: string,
  save: (nodes: readonly AxNode[]) => Promise<void>): Promise<void> {
  const preset = SCREENS.find(entry => entry.screen === screen);
  if (!preset) throw new Error("Unknown editor screen.");
  const { query } = preset;
  await checkDemo(base, run, true);
  await cdp.send("Page.enable");
  const nav = z.object({ frameId: z.string(), loaderId: z.string(), errorText: z.never().optional() }).parse(
    await cdp.send("Page.navigate", { url: `${base}/m/showcase-demo?${query}` }));
  const verify = async (typing = false) => {
    if (!await readyForScreen(cdp, base, query, run, nav, typing)) throw new Error("The expected Showcase screen is no longer ready.");
  };
  let ready = false;
  for (let tries = 0; !ready && tries < 180; tries++) {
    await pause(500);
    ready = await readyForScreen(cdp, base, query, run, nav);
  }
  if (!ready) throw new Error("The requested Showcase screen did not settle.");
  await cdp.send("Accessibility.enable");
  await verify();
  for (const { role, name } of screenPress(screen)) await press(cdp, role, name, verify);
  const typed = SCREENS.find((s) => s.screen === screen)?.type;
  if (typed) {
    await verify(true);
    await cdp.send("Input.insertText", { text: typed });
  }
  const answer = await settledTree(cdp, screen, verify);
  const nodes = compact(answer.nodes as AxNode[]);
  await verify();
  await save(nodes);
}

async function capture(chrome: string, base: string, out: string) {
  const run = await checkDemo(base);
  const temp = await mkdtemp(path.join(tmpdir(), "mutiny-a11y-tree-"));
  const browser = spawn(chrome, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0",
    "--window-size=1366,920", `--user-data-dir=${path.join(temp, "profile")}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  try {
    let port = "";
    for (let tries = 0; !port && tries < 100; tries++) {
      await pause(200);
      port = (await readFile(path.join(temp, "profile", "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]?.trim() ?? "";
    }
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("Chrome did not open its debugging port.");
    for (const { screen, query } of SCREENS) {
      const targets = targetsSchema.parse(await (await fetch(`http://127.0.0.1:${port}/json/list`, { redirect: "error" })).json());
      const tabs = targets.filter(t => t.type === "page");
      const page = tabs.length === 1 ? tabs[0] : null;
      if (!page?.webSocketDebuggerUrl) throw new Error("Chrome has no page to drive.");
      const socket = new URL(page.webSocketDebuggerUrl);
      if (socket.origin !== `ws://127.0.0.1:${port}` || socket.username || socket.password || socket.search || socket.hash ||
          !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(socket.pathname)) throw new Error("Unexpected local browser target.");
      const cdp = await connect(socket.href);
      try {
        await captureScreen(cdp, base, run, screen, async nodes => {
          const file = path.join(out, `${screen}.json`);
          const head = JSON.stringify({ format: "mutiny-ax-tree", version: 1, screen, source: `Showcase editor, ?${query}${typedNote(screen)}, 1366 x 920`, nodeCount: nodes.length });
          // One node per line, so a change to the editor shows as a readable diff.
          await writeFile(file, `${head.slice(0, -1)},"nodes":[\n${nodes.map((node) => JSON.stringify(node)).join(",\n")}\n]}\n`);
          console.log(`Saved ${screen}: ${nodes.length} nodes.`);
        });
      } finally {
        cdp.close();
      }
    }
  } finally {
    browser.kill();
    await pause(500);
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [chrome, base = "http://127.0.0.1:3095"] = process.argv.slice(2);
  if (!chrome) throw new Error("Run node --import tsx tools/ui/a11y-tree/capture.ts <path-to-chrome> [dev server URL].");
  capture(chrome, demoOrigin(base), path.join(path.dirname(fileURLToPath(import.meta.url)), "trees")).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
