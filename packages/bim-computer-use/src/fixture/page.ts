// SPDX-License-Identifier: Apache-2.0
//
// The fixture page (#3513): plain offline HTML, one scenario per load. Its own script reports what reached each
// control (raw pointer events, real click activations, input, submit) to the fixture server over a test-only channel,
// so a test reads the page's counters, never the driver's account of what it did. Fake values only. Not a user screen.

import { FIXTURE_APPROVAL_ATTRIBUTE, FIXTURE_SECRET_ATTRIBUTE, type FixtureScenario } from "./scenarios";

/** Fake values in the secret fields. A test checks that none of them ever reaches the event channel. */
export const FIXTURE_FAKE_SECRETS = { password: "fixture-fake-password", oneTimeCode: "000000", token: "fixture-fake-token" } as const;

export const EVENT_PATH = "/__fixture/event";
export const CONTROL_PATH = "/__fixture/control";

interface Body {
  readonly html: string;
  /** Runs on `advance`, after the first look. */
  readonly advance?: string;
  /** Runs once at load, before the page reports itself loaded. */
  readonly setup?: string;
}

const BODIES: Readonly<Record<string, Body>> = {
  "stale-removed": {
    html: `<main id="area"><button data-fx="save">Save</button></main>`,
    advance: `document.querySelector('[data-fx="save"]').remove();`,
  },
  "stale-duplicated": {
    html: `<main id="area"><button data-fx="save">Save</button></main>`,
    advance: `var area = document.getElementById("area"); area.innerHTML = '<button data-fx="save-new-1">Save</button><button data-fx="save-new-2">Save</button>';`,
  },
  "same-name": {
    html: `<section aria-label="Level 1"><button data-fx="delete-a">Delete</button></section><section aria-label="Level 2"><button data-fx="delete-b">Delete</button></section>`,
  },
  "covered-by-overlay": {
    html: `<div style="position:relative;width:300px;height:120px"><button data-fx="continue" style="position:absolute;left:20px;top:20px">Continue</button>`
      + `<div data-fx="overlay" style="position:absolute;inset:0;background:#fff;opacity:0.95">Loading</div></div>`,
  },
  "behind-modal": {
    html: `<button data-fx="continue">Continue</button><dialog id="dlg" data-fx="dialog"><p>Unsaved changes</p><button data-fx="dialog-close">Close</button></dialog>`,
    setup: `var dlg = document.getElementById("dlg"); if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");`,
  },
  "hidden-tab-input": {
    html: `<div role="tablist"><button role="tab" aria-selected="true" data-fx="tab-general">General</button><button role="tab" aria-selected="false" data-fx="tab-notes">Notes</button></div>`
      + `<div role="tabpanel" aria-label="General"><label>Name <input data-fx="name" value="Level 1"></label></div>`
      + `<div role="tabpanel" aria-label="Notes" hidden><label>Notes <input data-fx="notes"></label></div>`,
  },
  "disabled-button": {
    html: `<form data-fx="form"><label>Name <input data-fx="name"></label><button data-fx="submit" disabled>Submit</button></form>`,
  },
  "approval-in-stack": {
    html: `<div style="position:relative;width:320px;height:140px"><div role="dialog" aria-label="Approve changes" style="position:absolute;inset:0">`
      + `<button data-fx="approve" ${FIXTURE_APPROVAL_ATTRIBUTE}="apply" style="position:absolute;left:20px;top:60px">Apply</button>`
      + `<button data-fx="cancel" style="position:absolute;left:120px;top:60px">Cancel</button></div>`
      + `<div role="status" data-fx="toast" style="position:absolute;left:0;top:50px;width:110px;height:40px;background:#eee">Saved</div></div>`,
  },
  "secret-fields": {
    html: `<form data-fx="sign-in"><label>Password <input type="password" data-fx="password" value="${FIXTURE_FAKE_SECRETS.password}"></label>`
      + `<label>Code <input autocomplete="one-time-code" inputmode="numeric" data-fx="code" value="${FIXTURE_FAKE_SECRETS.oneTimeCode}"></label>`
      + `<label>Token <input ${FIXTURE_SECRET_ATTRIBUTE} data-fx="token" value="${FIXTURE_FAKE_SECRETS.token}"></label>`
      + `<label>Name <input data-fx="name"></label></form>`,
  },
};

/** The script every scenario shares. It reports by fetch to the server and never reads or sends a secret value. */
const REPORTER = `(function () {
  var run = document.documentElement.getAttribute("data-fx-run");
  function send(event) {
    event.run = run;
    fetch("${EVENT_PATH}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event), keepalive: true }).catch(function () {});
  }
  function control(node) {
    var el = node && node.closest ? node.closest("[data-fx]") : null;
    return el ? el.getAttribute("data-fx") : null;
  }
  function secret(el) {
    return el.type === "password" || el.getAttribute("autocomplete") === "one-time-code" || el.hasAttribute("${FIXTURE_SECRET_ATTRIBUTE}");
  }
  ["mousedown", "mouseup"].forEach(function (type) {
    document.addEventListener(type, function (e) { var c = control(e.target); if (c) send({ type: "raw", event: type, control: c, trusted: e.isTrusted }); }, true);
  });
  function watch(el) {
    if (el.__fx) return;
    el.__fx = true;
    el.addEventListener("click", function (e) { send({ type: "click", control: el.getAttribute("data-fx"), trusted: e.isTrusted }); });
  }
  function watchAll() { Array.prototype.forEach.call(document.querySelectorAll("button[data-fx], a[data-fx]"), watch); }
  document.addEventListener("input", function (e) {
    var el = e.target, c = control(el);
    if (!c) return;
    if (secret(el)) send({ type: "input", control: c, length: String(el.value).length });
    else send({ type: "input", control: c, value: String(el.value).slice(0, 200) });
  }, true);
  document.addEventListener("submit", function (e) { e.preventDefault(); send({ type: "submit", control: control(e.target) || "form" }); }, true);
  window.__fxWatchAll = watchAll;
  watchAll();
})();`;

const CONTROL = `(function () {
  var run = document.documentElement.getAttribute("data-fx-run");
  if (typeof EventSource !== "function") return;
  var source = new EventSource("${CONTROL_PATH}?run=" + run);
  source.addEventListener("advance", function () {
    if (typeof window.__fxAdvance === "function") window.__fxAdvance();
    window.__fxWatchAll();
    fetch("${EVENT_PATH}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "advanced", run: run }), keepalive: true }).catch(function () {});
  });
})();`;

/** The full page for one scenario load. `run` is the server's token for this load, hex only. */
export function fixturePage(scenario: FixtureScenario, run: string): string {
  if (!/^[0-9a-f]{32}$/.test(run)) throw new Error("the run token must be 32 hex characters");
  const body = BODIES[scenario.id];
  if (!body) throw new Error(`no fixture page for scenario ${scenario.id}`);
  const advance = body.advance ? `window.__fxAdvance = function () { ${body.advance} };` : "";
  const loaded = `fetch("${EVENT_PATH}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "loaded", scenario: "${scenario.id}", run: document.documentElement.getAttribute("data-fx-run") }), keepalive: true }).catch(function () {});`;
  return `<!doctype html><html lang="en" data-fx-run="${run}" data-fx-scenario="${scenario.id}"><head><meta charset="utf-8">`
    + `<title>Fixture ${scenario.issueNumber}: ${scenario.title}</title></head><body>${body.html}`
    + `<script>${advance}${body.setup ?? ""}</script><script>${REPORTER}</script>`
    + (scenario.changesAfterLook ? `<script>${CONTROL}</script>` : "")
    + `<script>${loaded}</script></body></html>`;
}

export const hasFixturePage = (id: string): boolean => Object.prototype.hasOwnProperty.call(BODIES, id);
