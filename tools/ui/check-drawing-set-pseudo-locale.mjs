#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";

const browser = process.argv[2];
const base = new URL(process.argv[3] ?? "http://127.0.0.1:3095");
if (!browser || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) || base.protocol !== "http:") {
  throw new Error("Run this against the local synthetic Showcase with a path to Chrome or Chromium and an optional localhost origin.");
}
const request = (url) => fetch(url, { signal: AbortSignal.timeout(10_000) });
const config = await request(new URL("/demo-config.json", base)).then((response) => response.json());
assert.equal(config.authority, "in-process", "Use the local synthetic Showcase server.");
assert.equal(config.drawingSets, true, "The local drawing-set service must be active.");

async function eventually(fn, message, timeout = 25_000) {
  const until = Date.now() + timeout;
  for (;;) {
    try { const value = await fn(); if (value) return value; } catch {}
    if (Date.now() >= until) throw new Error(message);
    await pause(120);
  }
}

async function snapshot() {
  const response = await request(new URL("/export.pdf", base));
  assert.equal(response.status, 200);
  const digest = response.headers.get("x-snapshot-sha256");
  assert.match(digest, /^[a-f0-9]{64}$/u);
  await response.arrayBuffer();
  return { digest, revision: response.headers.get("x-model-revision") };
}

// Built-in title blocks use WinAnsi hex strings. Inspect the PDF returned by the print receipt.
function checkCoverLabels(doc) {
  const contents = doc.getPage(0).node.Contents();
  const refs = contents && "asArray" in contents ? contents.asArray() : contents ? [contents] : [];
  const labels = new Set();
  for (const ref of refs) {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    const operators = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    for (const match of operators.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) {
      labels.add(new TextDecoder("windows-1252").decode(Buffer.from(match[1], "hex")));
    }
  }
  for (const text of ["N° DE PROJET", "P-SYN-025", "N° DE CONTRAT", "AG-SYN-462", "RÉVISION", "NON ÉMIS", "N° DE FEUILLE", "G-025", "COVER AND DRAWING INDEX"]) {
    assert(labels.has(text), "Missing French label or authored value on G-025: " + text);
  }
  assert(!labels.has("SHEET NUMBER"), "An English fallback replaced the French sheet number label.");
}

async function run(theme) {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(temp, "mutiny-drawing-layout-"));
  const chrome = spawn(browser, [
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking", "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1", ...(process.env.BIM_UI_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
    `--user-data-dir=${profile}`, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  let browserError;
  chrome.on("error", (error) => { browserError = error; });
  let socket;
  try {
    const port = await eventually(async () => (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]?.trim(), "Chrome debugger did not start.");
    if (browserError) throw browserError;
    // Chromium can publish the debugging port before it creates the initial page.
    const pageUrl = await eventually(async () => {
      const tabs = await request(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      return tabs.find((target) => target.type === "page" && target.url === "about:blank")?.webSocketDebuggerUrl;
    }, "Chrome did not create its blank page.");
    socket = new WebSocket(pageUrl);
    await once(socket, "open", { signal: AbortSignal.timeout(10_000) });
    let id = 0;
    const call = (method, params = {}, timeoutMs = 12_000) => new Promise((ok, fail) => {
      const requestId = ++id;
      const listener = (message) => {
        const reply = JSON.parse(message.data);
        if (reply.id !== requestId) return;
        clearTimeout(timeout);
        socket.removeEventListener("message", listener);
        if (reply.error) fail(new Error(reply.error.message));
        else ok(reply.result);
      };
      const timeout = setTimeout(() => {
        socket.removeEventListener("message", listener);
        fail(new Error(`Chrome did not answer ${method}.`));
      }, timeoutMs);
      socket.addEventListener("message", listener);
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
    const evaluate = async (fn, ...args) => {
      const reply = await call("Runtime.evaluate", {
        expression: `(${fn.toString()})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true,
      });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result.value;
    };
    const viewport = (width, height) => call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const key = async (name, code) => {
      const args = { key: name, code: name, windowsVirtualKeyCode: code };
      await call("Input.dispatchKeyEvent", name === "Enter"
        ? { type: "keyDown", text: "\r", unmodifiedText: "\r", ...args }
        : { type: "rawKeyDown", ...args });
      await call("Input.dispatchKeyEvent", { type: "keyUp", ...args });
    };
    await viewport(1440, 850);
    const emulateTheme = () => call("Emulation.setEmulatedMedia", { media: "screen", features: [{ name: "prefers-color-scheme", value: theme }] });
    await emulateTheme();
    await call("Emulation.setLocaleOverride", { locale: "en_XA" });
    // A fresh local Showcase may compile the editor before sending the page.
    await call("Page.navigate", { url: new URL("/m/showcase-demo?view=sheet", base).href }, 60_000);
    await call("Page.bringToFront");
    const sheetsTab = "[data-testid=ribbon-tab-sheets]";
    const print = "[data-testid=ribbon-print-set]:not(:disabled):not([aria-disabled=true]), [data-testid=panel-print-set]:not(:disabled)";
    const dialog = "[data-testid=print-set-dialog]";
    const primary = "[data-testid=print-set-confirm]:not(:disabled)";
    await eventually(() => evaluate((s) => Boolean(document.querySelector(s)), sheetsTab), "Open the served Showcase editor.", 90_000);
    // A renderer swap during navigation can clear the initial media override.
    await emulateTheme();
    await eventually(() => evaluate((s, mode) =>
      document.querySelector(s)?.closest("[data-mutiny-scheme]")?.getAttribute("data-mutiny-scheme") === mode,
    sheetsTab, theme), "The editor did not adopt the " + theme + " scheme.");
    await evaluate((s) => document.querySelector(s).click(), sheetsTab);
    await eventually(() => evaluate((s) => Boolean(document.querySelector(s)), print), "The live synthetic Showcase has no reachable Print set command.");
    await evaluate((s) => document.querySelector(s).click(), print);
    await eventually(() => evaluate((s) => Boolean(document.querySelector(s)), dialog), "The live Print set dialog did not open.");
    const otherSheets = await evaluate((s) => {
      const pane = document.querySelector(s);
      const picks = [...pane.querySelectorAll("[data-testid=set-sheet-picker] [role=checkbox][aria-checked=true]")];
      if (picks.length < 2) throw new Error("Use a dense synthetic drawing set, not a component fixture.");
      const target = picks.find(box => box.id === "set-sheet-sheet-g025-title");
      if (!target) throw new Error("Open Showcase with G-025 selected.");
      return picks.filter(box => box !== target).map(box => box.id);
    }, dialog);
    // Each selection renders the quality gate again. Reacquire the live checkbox
    // and give each interaction its own bounded call, even on a large Showcase.
    for (const id of otherSheets) {
      await evaluate(async (id) => {
        const box = document.getElementById(id);
        if (box?.getAttribute("aria-checked") !== "true") throw new Error("Missing selected sheet " + id);
        box.click();
        await new Promise((done) => requestAnimationFrame(done));
      }, id);
    }
    await evaluate(async (s) => {
      const pane = document.querySelector(s);
      const detail = pane.querySelector("[data-testid=preprint-quality-gate] button[aria-expanded=false]");
      if (!detail) throw new Error("The live Showcase lint summary must include reviewable findings.");
      detail.click();
      await new Promise((done) => requestAnimationFrame(done));
    }, dialog);
    await viewport(360, 500);
    await evaluate((s) => {
      document.documentElement.lang = "en-XA";
      const pane = document.querySelector(s);
      const text = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
      const vowels = { a: "áá", e: "éé", i: "íí", o: "óó", u: "úú" };
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        const before = node.textContent;
        if (before.trim()) node.textContent = before.replace(/\S(?:[\s\S]*\S)?/u, (line) => `⟦${line.replace(/[aeiou]/gu, (vowel) => vowels[vowel])} ··· ⟧`);
      }
    }, dialog);
    for (let step = 0; step < 100; step++) {
      if (await evaluate((s) => document.activeElement?.matches(s), primary)) break;
      await key("Tab", 9);
    }
    const measured = await evaluate((d, p) => {
      const pane = document.querySelector(d);
      const action = pane.querySelector(p);
      const r = action.getBoundingClientRect(), box = pane.getBoundingClientRect();
      const gate = pane.querySelector("[data-testid=preprint-quality-gate]");
      const picker = pane.querySelector("[data-testid=set-sheet-picker]");
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      const label = document.createRange();
      label.selectNodeContents(action);
      const labelFits = [...label.getClientRects()].every((part) =>
        part.left >= r.left - 1 && part.right <= r.right + 1 && part.top >= r.top - 1 && part.bottom <= r.bottom + 1);
      const fits = (el) => el.scrollWidth <= el.clientWidth + 1;
      return {
        scheme: pane.closest("[data-mutiny-scheme]")?.getAttribute("data-mutiny-scheme"),
        locale: document.documentElement.lang, width: innerWidth, height: innerHeight,
        pane: [pane.clientWidth, pane.scrollWidth], gate: [gate.clientWidth, gate.scrollWidth], picker: [picker.clientWidth, picker.scrollWidth],
        focused: document.activeElement === action, labelFits, hit: hit === action || action.contains(hit),
        visible: r.left >= box.left && r.right <= box.right && r.top >= Math.max(0, box.top) && r.bottom <= Math.min(innerHeight, box.bottom),
        horizontalOverflow: !fits(pane) || !fits(gate) || !fits(picker), copyExpanded: action.innerText.includes("⟦") && gate.innerText.includes("⟦"),
        selected: pane.querySelectorAll("[data-testid=set-sheet-picker] [role=checkbox][aria-checked=true]").length,
      };
    }, dialog, primary);
    assert.deepEqual({ ...measured, pane: undefined, gate: undefined, picker: undefined }, {
      scheme: theme, locale: "en-XA", width: 360, height: 500, pane: undefined, gate: undefined, picker: undefined,
      focused: true, labelFits: true, hit: true, visible: true, horizontalOverflow: false, copyExpanded: true, selected: 1,
    }, `The ${theme} expanded-copy layout cannot safely reach Print set. ${JSON.stringify(measured)}`);
    const before = await snapshot();
    await key("Enter", 13);
    const receipt = await eventually(() => evaluate((s) => {
      const state = document.querySelector("[data-testid=print-set-result]");
      const download = state?.querySelector("[data-testid=print-set-download]");
      const error = document.querySelector(s)?.querySelector("[role=alert]")?.textContent;
      return error ? { error } : download && { number: state.querySelector("[data-testid=drawing-set-receipt] ol li strong")?.textContent, confirmed: state.querySelectorAll("[data-testid=drawing-set-receipt] ol li").length, url: download.href };
    }, dialog), "The native keyboard action did not return a print receipt.", 40_000);
    assert.equal(receipt.error, undefined);
    assert.equal(receipt.confirmed, 1);
    assert.equal(receipt.number, "G-025");
    assert.equal(new URL(receipt.url).origin, base.origin);
    const pdf = await request(receipt.url);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get("content-type"), /^application\/pdf/u);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), receipt.confirmed, "The reopened PDF must match the confirmed page count.");
    checkCoverLabels(doc);
    assert.deepEqual(await snapshot(), before);
    console.log(JSON.stringify({ theme, ...measured, sheet: receipt.number, labelLanguage: "fr", confirmedPages: receipt.confirmed, pdfBytes: bytes.length, modelRevision: before.revision, modelUnchanged: true }));
  } finally {
    socket?.close();
    if (chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill();
      await Promise.race([once(chrome, "exit").catch(() => undefined), pause(2_000)]);
    }
    const owned = await realpath(profile);
    if (!process.argv.includes("--keep-profile") && path.dirname(owned) === temp && path.basename(owned).startsWith("mutiny-drawing-layout-"))
      await rm(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

for (const theme of ["light", "dark"]) await run(theme);
