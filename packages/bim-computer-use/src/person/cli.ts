// SPDX-License-Identifier: Apache-2.0
//
// node --import tsx packages/bim-computer-use/src/person/cli.ts --url http://127.0.0.1:3197/m/showcase-demo
//
// The person driver's terminal prompt (#3530), read-only. It runs only in an interactive local terminal and opens no
// listener. It launches the same fresh, hardened browser as the QC run, on one loopback page, and writes the normal
// trace to a private folder outside the source tree, with every line marked as made by a person.
//
// Exit codes: 0 the person quit or input ended, 3 the session could not start, was refused or stopped early.

import { tmpdir } from "node:os";
import { BrowserDriver, findBrowser, type DriverEvent } from "../cdp/browser";
import { checkPageUrl, normalizeAllowedHost } from "../guards";
import { insideSourceTree } from "../paths";
import { createPolicy, DEFAULT_LIMITS } from "../policy";
import { RefusedError } from "../refusal";
import { TraceWriter } from "../trace";
import { PersonSession, refusalText, runPersonPrompt } from "./session";

const USAGE = "usage: person --url http://127.0.0.1:<port>/<page> [--keep-captures] [--parent <folder outside the source tree>]";

function argument(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(args: readonly string[]): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("refused: the person driver runs only in an interactive local terminal");
    return 3;
  }
  const url = argument(args, "url");
  if (!url) {
    console.error(USAGE);
    return 3;
  }
  const parent = argument(args, "parent");
  if (insideSourceTree(parent ?? tmpdir())) {
    console.error("refused: the trace folder must be outside any source tree");
    return 3;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.error("refused: bad_url: the address could not be read as a URL");
    return 3;
  }
  const host = normalizeAllowedHost(`${parsed.hostname}:${parsed.port || "80"}`);
  if (!host.ok) {
    console.error(refusalText(host));
    return 3;
  }
  const made = createPolicy({ mode: "read-only", allowedHosts: [host.host], limits: DEFAULT_LIMITS });
  if (!made.ok) {
    console.error(refusalText(made));
    return 3;
  }
  const { policy } = made;
  const page = checkPageUrl(url, policy.allowedHosts);
  if (!page.ok) {
    console.error(refusalText(page));
    return 3;
  }
  const found = findBrowser();
  if (found.state !== "known") {
    console.error("refused: no local Chrome or Edge was found; set MUTINY_CU_BROWSER to one (nothing is ever downloaded)");
    return 3;
  }
  const keepCaptures = args.includes("--keep-captures");
  const trace = TraceWriter.open({ keepCaptures, actor: "person", ...(parent ? { parent } : {}) });
  if (!(trace instanceof TraceWriter)) {
    console.error(refusalText(trace));
    return 3;
  }
  console.log(`trace folder: ${trace.dir}`);
  trace.record({ kind: "env", tool: "bim-computer-use person", mode: policy.mode, policyDigest: policy.digest, pageUrl: page.url.href, keepCaptures, platform: process.platform });

  const onEvent = (event: DriverEvent) => {
    if (event.refusal) {
      trace.record({ kind: "refusal", code: event.refusal.code, effect: event.refusal.effect, detail: event.refusal.detail });
      console.log(refusalText(event.refusal));
    } else if (event.note) {
      trace.record({ kind: "note", detail: event.note });
    }
  };
  const stop = new AbortController();
  const onInterrupt = () => stop.abort();
  process.once("SIGINT", onInterrupt);
  let driver: BrowserDriver | null = null;
  let ending = "error";
  try {
    driver = await BrowserDriver.launch({ executable: found.value, allowedHosts: policy.allowedHosts, page: page.url.href, onEvent });
    const browser = driver;
    console.log(`browser: ${browser.product}`);
    await browser.navigate(page.url.href);
    const session = new PersonSession(policy, trace, { pageHost: () => browser.pageHost(page.url.href), look: () => browser.look() });
    ending = await runPersonPrompt(session, { input: process.stdin, output: process.stdout, signal: stop.signal });
  } catch (error) {
    if (error instanceof RefusedError) {
      trace.record({ kind: "refusal", code: error.refusal.code, effect: error.refusal.effect, detail: error.refusal.detail });
      console.error(refusalText(error.refusal));
    } else {
      trace.record({ kind: "error", errorType: error instanceof Error ? error.name : "unknown" });
      console.error(`the session stopped: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  } finally {
    process.off("SIGINT", onInterrupt);
    await driver?.close().catch(() => undefined);
    trace.close(ending);
  }
  console.log(`session ${ending}; trace: ${trace.dir}`);
  return ending === "quit" || ending === "ended" ? 0 : 3;
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (error: unknown) => {
  console.error(`the session failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 3;
});
