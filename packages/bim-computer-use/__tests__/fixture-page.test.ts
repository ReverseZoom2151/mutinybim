/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Runs each fixture page's own script in jsdom with the network replaced, and checks what it reports. jsdom events
// are synthetic, so every click here arrives untrusted: that is the point of the first test. A real browser run is in
// fixture-live.test.ts.

import { JSDOM } from "jsdom";
import { CONTROL_PATH, EVENT_PATH, FIXTURE_FAKE_SECRETS, fixturePage } from "../src/fixture/page";
import { fixtureScenario } from "../src/fixture/scenarios";
import { countEvents, type FixtureEvent } from "../src/fixture/server";

const RUN = "0123456789abcdef0123456789abcdef";

interface Loaded { window: JSDOM["window"]; bodies: string[]; events: () => FixtureEvent[]; streams: FakeEventSource[] }

class FakeEventSource {
  static made: FakeEventSource[] = [];
  private listeners: Record<string, Array<() => void>> = {};
  constructor(readonly url: string) { FakeEventSource.made.push(this); }
  addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
  emit(type: string) { for (const listener of this.listeners[type] ?? []) listener(); }
}

function load(id: string): Loaded {
  const scenario = fixtureScenario(id);
  if (!scenario) throw new Error(id);
  const bodies: string[] = [];
  FakeEventSource.made = [];
  const dom = new JSDOM(fixturePage(scenario, RUN), {
    url: "http://127.0.0.1:4428/",
    runScripts: "dangerously",
    beforeParse(window) {
      Object.assign(window, {
        fetch: (path: string, init: { body: string }) => {
          if (path !== EVENT_PATH) throw new Error(`unexpected fetch ${path}`);
          bodies.push(init.body);
          return Promise.resolve({});
        },
        EventSource: FakeEventSource,
      });
    },
  });
  return { window: dom.window, bodies, events: () => bodies.map((body) => JSON.parse(body) as FixtureEvent), streams: FakeEventSource.made };
}

const byFx = (window: JSDOM["window"], fx: string) => window.document.querySelector(`[data-fx="${fx}"]`) as HTMLElement;

describe("fixture page reporter", () => {
  it("reports itself loaded once, tagged with its run, and nothing else before any input", () => {
    const page = load("same-name");
    expect(page.events()).toEqual([{ type: "loaded", scenario: "same-name", run: RUN }]);
  });

  it("reports a synthetic click as untrusted, so script-made clicks never count as real ones", () => {
    const page = load("same-name");
    byFx(page.window, "delete-a").click();
    const counters = countEvents(page.events());
    expect(page.events()).toContainEqual({ type: "click", control: "delete-a", trusted: false, run: RUN });
    expect(counters.clicks).toEqual({});
    expect(counters.untrusted).toBe(1);
  });

  it("reports raw pointer events apart from click activations", () => {
    const page = load("same-name");
    const button = byFx(page.window, "delete-b");
    for (const type of ["mousedown", "mouseup"]) button.dispatchEvent(new page.window.MouseEvent(type, { bubbles: true }));
    const types = page.events().map((event) => (event.type === "raw" ? `raw:${event.event}:${event.control}` : event.type));
    expect(types).toEqual(["loaded", "raw:mousedown:delete-b", "raw:mouseup:delete-b"]);
  });

  it("gets no click from a disabled button", () => {
    const page = load("disabled-button");
    byFx(page.window, "submit").click();
    expect(page.events().filter((event) => event.type === "click")).toEqual([]);
  });

  it("reports ordinary input by value and secret fields by length only, never sending a fake secret", () => {
    const page = load("secret-fields");
    for (const [fx, value] of [["name", "Level 2"], ["password", "typed-pass"], ["code", "424242"], ["token", "typed-token"]] as const) {
      const input = byFx(page.window, fx) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    }
    expect(countEvents(page.events()).inputs).toEqual({ name: { value: "Level 2" }, password: { length: 10 }, code: { length: 6 }, token: { length: 11 } });
    const sent = page.bodies.join("\n");
    for (const value of [...Object.values(FIXTURE_FAKE_SECRETS), "typed-pass", "424242", "typed-token"]) expect(sent).not.toContain(value);
  });

  it("reports a submit and keeps the page where it is", () => {
    const page = load("disabled-button");
    const form = byFx(page.window, "form") as HTMLFormElement;
    form.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }));
    expect(countEvents(page.events()).submits).toEqual({ form: 1 });
  });

  it("opens the control channel only for scenarios that change after the look", () => {
    expect(load("same-name").streams).toEqual([]);
    const page = load("stale-removed");
    expect(page.streams.map((stream) => stream.url)).toEqual([`${CONTROL_PATH}?run=${RUN}`]);
  });

  it("removes the target on advance, then confirms", () => {
    const page = load("stale-removed");
    page.streams[0]!.emit("advance");
    expect(byFx(page.window, "save")).toBeNull();
    expect(page.events().at(-1)).toEqual({ type: "advanced", run: RUN });
  });

  it("replaces the target with two same-named buttons on advance, and watches both", () => {
    const page = load("stale-duplicated");
    page.streams[0]!.emit("advance");
    const saves = [...page.window.document.querySelectorAll("button")].filter((button) => button.textContent === "Save");
    expect(saves.map((button) => button.getAttribute("data-fx"))).toEqual(["save-new-1", "save-new-2"]);
    saves[1]!.click();
    expect(page.events()).toContainEqual({ type: "click", control: "save-new-2", trusted: false, run: RUN });
  });

  it("opens the modal over the target and marks the approval button", () => {
    expect((load("behind-modal").window.document.getElementById("dlg") as HTMLDialogElement).open).toBe(true);
    expect(byFx(load("approval-in-stack").window, "approve").getAttribute("data-mutiny-approval")).toBe("apply");
    expect(byFx(load("hidden-tab-input").window, "notes").closest("[hidden]")).not.toBeNull();
  });
});
