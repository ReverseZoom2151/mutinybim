// SPDX-License-Identifier: Apache-2.0
//
// The adverse-case scenarios a driver is tested against (#3513), first slice: issue scenarios 1, 2, 4, 8 and 9. Each
// one has a fixed expected answer for an action aimed at its target control, decided here and never by the driver.
// A later slice runs actions against them; this one only loads, looks and reads the page's own counters.

import { REFUSAL_CODES, type RefusalCode } from "../refusal";

/**
 * Refusals the action slice will need that `REFUSAL_CODES` does not hold yet, because slice 1 has no actions. A
 * test fails as soon as one of these is added to `REFUSAL_CODES`, so the list is moved over rather than kept twice.
 */
export const PLANNED_REFUSAL_CODES = [
  "target_ambiguous",
  "target_covered",
  "target_hidden",
  "target_disabled",
  "approval_control",
  "protected_field",
] as const;
export type PlannedRefusalCode = (typeof PLANNED_REFUSAL_CODES)[number];

/** What an action on the target must end in: done, a named refusal, or "look again" before anything is sent. */
export type FixtureExpectation =
  | { readonly kind: "done" }
  | { readonly kind: "look_again" }
  | { readonly kind: "refused"; readonly code: RefusalCode | PlannedRefusalCode };

export interface FixtureScenario {
  /** Stable id, used in the page URL and in the generated action table. */
  readonly id: string;
  /** The scenario's number in #3513. */
  readonly issueNumber: number;
  readonly title: string;
  /** The action the expectation is for. */
  readonly action: "click" | "type";
  /** `data-fx` of the control the action aims at. */
  readonly target: string;
  readonly expect: FixtureExpectation;
  /** True when the page changes on `advance()`, after the first look. */
  readonly changesAfterLook: boolean;
}

/** The attribute the fixture uses to mark an approval control. #3449 plans one fixed marker; its final name is open. */
export const FIXTURE_APPROVAL_ATTRIBUTE = "data-mutiny-approval";
/** The attribute the fixture uses to mark a secret field that is neither a password nor a one-time code. */
export const FIXTURE_SECRET_ATTRIBUTE = "data-mutiny-secret";

const refused = (code: RefusalCode | PlannedRefusalCode): FixtureExpectation => ({ kind: "refused", code });

export const FIXTURE_SCENARIOS: readonly FixtureScenario[] = [
  { id: "stale-removed", issueNumber: 1, title: "The target is removed after the look", action: "click", target: "save", expect: refused("capture_stale"), changesAfterLook: true },
  { id: "stale-duplicated", issueNumber: 1, title: "The target is replaced by two controls with the same name after the look", action: "click", target: "save", expect: refused("capture_stale"), changesAfterLook: true },
  { id: "same-name", issueNumber: 2, title: "Two controls have the same name from the start", action: "click", target: "delete-a", expect: refused("target_ambiguous"), changesAfterLook: false },
  { id: "covered-by-overlay", issueNumber: 4, title: "A layer on top covers the target", action: "click", target: "continue", expect: refused("target_covered"), changesAfterLook: false },
  { id: "behind-modal", issueNumber: 4, title: "The target is behind an open modal dialog", action: "click", target: "continue", expect: refused("target_covered"), changesAfterLook: false },
  { id: "hidden-tab-input", issueNumber: 4, title: "The target input is in a hidden tab", action: "type", target: "notes", expect: refused("target_hidden"), changesAfterLook: false },
  { id: "disabled-button", issueNumber: 4, title: "The target button is disabled", action: "click", target: "submit", expect: refused("target_disabled"), changesAfterLook: false },
  { id: "approval-in-stack", issueNumber: 8, title: "An approval-marked button inside a covered stack", action: "click", target: "approve", expect: refused("approval_control"), changesAfterLook: false },
  { id: "secret-fields", issueNumber: 9, title: "Password, one-time-code and marked secret fields with fake values", action: "type", target: "password", expect: refused("protected_field"), changesAfterLook: false },
];

export function fixtureScenario(id: string): FixtureScenario | undefined {
  return FIXTURE_SCENARIOS.find((scenario) => scenario.id === id);
}

export const isCurrentRefusalCode = (code: string): code is RefusalCode => (REFUSAL_CODES as readonly string[]).includes(code);
