/**
 * @jest-environment jsdom
 *
 * Approve, Decline, Dismiss and Return carry the approval-control marker on
 * every web page and bar that shows them (#3449, slice 2), so computer-use
 * policy can refuse a click on them.
 */
import "@testing-library/jest-dom";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { APPROVAL_CONTROL_ATTRIBUTE, APPROVAL_CONTROL_SELECTOR } from "@permitzip/bim-ui";
import { ApprovalNotices } from "../client/ApprovalNotices";
import { Approvals } from "../client/approvals";
import { approvalPage, approvalsPage } from "../src/pages";
import type { PendingApproval } from "../src/assistant-approvals";
import type { WebConfig } from "../src/config";
import type { UserRow } from "../src/db";

const config = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir: "", modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false } as unknown as WebConfig;
const user = { id: "u1", email: "sam@example.com", display_name: "Sam Example", password_hash: "x", color_scheme: "system" } as unknown as UserRow;
const waiting: PendingApproval = {
  id: "approval-1", userId: "u1", clientName: "Example assistant", modelId: "m1", modelName: "Example model",
  summary: "Repaint the lobby", details: ["Changes 1 wall."], createdAt: 0, kind: "edit", key: "k", state: "waiting", outcome: null, landing: null,
};

/** Every control that posts to an approval, and every decision button, with whether it sits inside the marker. */
function decisions(root: ParentNode) {
  const forms = [...root.querySelectorAll<HTMLFormElement>('form[action^="/approvals/"]')];
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button[name="decision"]')];
  return [...forms, ...buttons].map((el) => ({ what: el.outerHTML.slice(0, 80), marked: el.closest(APPROVAL_CONTROL_SELECTOR) !== null }));
}

test.each([
  ["one request", () => approvalPage(config, user, waiting)],
  ["the list", () => approvalsPage(config, user, [waiting])],
])("Approve and Decline on %s are inside the marker", (_name, page) => {
  const doc = new DOMParser().parseFromString(page(), "text/html");
  const found = decisions(doc);
  expect(found.length).toBeGreaterThan(0);
  expect(found.filter((d) => !d.marked)).toEqual([]);
  expect(doc.querySelector(APPROVAL_CONTROL_SELECTOR)?.getAttribute(APPROVAL_CONTROL_ATTRIBUTE)).toBe("assistant-approval");
});

test("the bar in the editor marks each request's buttons", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = jest.fn(async () => ({
    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
    json: async () => ({ waiting: [{ assistant: "Example assistant", modelId: "hall", modelName: "Hall", title: "Repaint the lobby", askedAt: 1, id: "plain", href: "/approvals/plain" }] }),
  }) as Response) as never;
  try {
    render(createElement(ApprovalNotices, { approvals: new Approvals(), modelId: "hall", modelName: "Hall", onSignedOut: jest.fn() }));
    const notice = await screen.findByTestId("approval-notice");
    const buttons = [...notice.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Approve", "Decline"]);
    for (const button of buttons) expect(button.closest(APPROVAL_CONTROL_SELECTOR)).toBe(notice);
  } finally {
    globalThis.fetch = original;
  }
});
