/**
 * @jest-environment jsdom
 */
// SPDX-License-Identifier: Apache-2.0
//
// The snapshot script's inline-colour read, on a page shaped like the editor's status bar: the facts it reports let
// checkColourSource tell the work group's colour dot from a theme breach.

import { checkColourSource } from "../src/qc/checks";
import { pageSnapshot, SNAPSHOT_SCRIPT } from "../src/qc/page-scripts";

const sizes = new Map<string, number>([["dot", 10], ["chip", 12], ["block", 40]]);
beforeEach(() => {
  jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const size = sizes.get(this.getAttribute("data-size") ?? "") ?? 0;
    return { x: 0, y: 0, width: size, height: size, top: 0, left: 0, right: size, bottom: size, toJSON: () => ({}) } as DOMRect;
  });
});

function snapshot(html: string) {
  document.body.innerHTML = html;
  const parsed = pageSnapshot.safeParse(window.eval(SNAPSHOT_SCRIPT));
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

test("the active group's dot is reported as a data colour, and other literal colours still fail", () => {
  const dot = '<button data-testid="active-group"><span aria-hidden="true" data-size="dot" style="background-color: rgb(204, 51, 0)"></span>Group A</button>';
  const swatchOnly = snapshot(dot);
  expect(swatchOnly.inline).toEqual([{ testid: "active-group", tag: "span", prop: "background-color", element: { ariaHidden: true, hasText: false, width: 10, height: 10, props: ["background-color"] } }]);
  expect(checkColourSource(swatchOnly.inline, swatchOnly.styledCapped)).toMatchObject({ status: "pass", notRead: "data colour (not checked): active-group span background-color" });

  const others = [
    '<span data-testid="t" aria-hidden="true" data-size="chip" style="background-color: #c30">A</span>',
    '<span data-testid="b" aria-hidden="true" data-size="block" style="background: #c30"></span>',
    '<span data-testid="f" aria-hidden="true" data-size="chip" style="color: #c30"></span>',
    '<span data-testid="v" data-size="chip" style="background-color: #c30"></span>',
  ];
  const mixed = snapshot(dot + others.join(""));
  const result = checkColourSource(mixed.inline, mixed.styledCapped);
  expect(result.status).toBe("fail");
  expect(result.findings.map((f) => f.testid)).toEqual(["t", "b", "f", "v"]);
  expect(result.notRead).toBe("data colour (not checked): active-group span background-color");
});

test("a --mutiny-* variable is not a literal colour", () => {
  const page = snapshot('<span data-testid="ok" data-size="block" style="background-color: var(--mutiny-surface); color: var(--mutiny-text)">x</span>');
  expect(page.inline).toEqual([]);
});
