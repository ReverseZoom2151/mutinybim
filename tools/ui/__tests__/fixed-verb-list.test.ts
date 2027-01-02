/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The fixed verb list (#3514, proposal 4). The verbs the computer-use loop can
// use are written out once below. Every list of them in tools/ui must hold
// exactly these verbs, so a new verb, or one dropped from a single list, fails
// here until this file changes too, in a reviewed change.
//
// The verbs are still spelled in several runtime files on main. This test
// pins all of them to one expected list; moving them into one runtime list is
// left for later.

import { ACTION_VERBS, INPUT_ACTION_VERBS, READ_ACTION_VERBS, computerUseActionSchema } from "../action-retry-safety";
import { EFFECT_VERBS } from "../action-effects";
import { REACHABILITY_ACTION_KINDS } from "../click-reachability";
import { PERSON_ACTION_LIST } from "../person-driver";
import { INPUT_ACTIONS, READ_ONLY_ALLOWED_ACTIONS, screenActionSchema, type ScreenActionKind } from "../policy-replay";
import { VERB_TABLE } from "../screen-action-gate";

/** The verbs that only read the screen. A read-only session may use these and no others. */
const EXPECTED_READ_VERBS = ["look", "read", "wait"] as const;
/** The verbs that send input to the screen. */
const EXPECTED_INPUT_VERBS = ["scroll", "click", "type", "key"] as const;
const EXPECTED_VERBS = [...EXPECTED_READ_VERBS, ...EXPECTED_INPUT_VERBS] as const;

/** Only a real pointer can hover or drag, so these have declared effects but are not loop verbs. */
const EXPECTED_POINTER_ONLY_VERBS = ["hover", "drag"] as const;

// A verb added to the policy's type, or dropped from it, fails typecheck here:
// this record must name every `ScreenActionKind` and nothing else.
const TYPE_PIN: Readonly<Record<ScreenActionKind, true>> = { look: true, read: true, wait: true, scroll: true, click: true, type: true, key: true };

/** What differs between a list and the expected verbs: an extra, a missing or a repeated verb. Empty means they match. */
function drift(name: string, actual: Iterable<string>, expected: readonly string[]): string[] {
  const seen = [...actual];
  const problems: string[] = [];
  for (const verb of seen) if (!expected.includes(verb)) problems.push(`${name} has an unexpected verb: ${verb}`);
  for (const verb of expected) if (!seen.includes(verb)) problems.push(`${name} is missing the verb: ${verb}`);
  for (const verb of new Set(seen.filter((verb, index) => seen.indexOf(verb) !== index))) problems.push(`${name} repeats the verb: ${verb}`);
  return problems;
}

describe("the verb list check proves it can fail (#3514)", () => {
  it("passes a list with the expected verbs in any order", () => {
    expect(drift("sample", ["key", "look", "type", "scroll", "wait", "click", "read"], EXPECTED_VERBS)).toEqual([]);
  });

  it("names an added, a missing and a repeated verb", () => {
    expect(drift("sample", [...EXPECTED_VERBS, "drag"], EXPECTED_VERBS)).toEqual(["sample has an unexpected verb: drag"]);
    expect(drift("sample", EXPECTED_VERBS.filter((verb) => verb !== "key"), EXPECTED_VERBS)).toEqual(["sample is missing the verb: key"]);
    expect(drift("sample", [...EXPECTED_VERBS, "click"], EXPECTED_VERBS)).toEqual(["sample repeats the verb: click"]);
  });

  it("fails on an empty list instead of passing it", () => {
    expect(drift("sample", [], EXPECTED_VERBS)).toHaveLength(EXPECTED_VERBS.length);
  });
});

describe("every verb list in tools/ui holds the fixed verbs (#3514)", () => {
  const lists: ReadonlyArray<readonly [string, Iterable<string>, readonly string[]]> = [
    ["policy-replay.ts READ_ONLY_ALLOWED_ACTIONS", READ_ONLY_ALLOWED_ACTIONS, EXPECTED_READ_VERBS],
    ["policy-replay.ts INPUT_ACTIONS", INPUT_ACTIONS, EXPECTED_INPUT_VERBS],
    ["action-retry-safety.ts READ_ACTION_VERBS", READ_ACTION_VERBS, EXPECTED_READ_VERBS],
    ["action-retry-safety.ts INPUT_ACTION_VERBS", INPUT_ACTION_VERBS, EXPECTED_INPUT_VERBS],
    ["action-retry-safety.ts ACTION_VERBS", ACTION_VERBS, EXPECTED_VERBS],
    ["screen-action-gate.ts VERB_TABLE", Object.keys(VERB_TABLE), EXPECTED_VERBS],
    ["person-driver.ts PERSON_ACTION_LIST", PERSON_ACTION_LIST, EXPECTED_VERBS],
    ["click-reachability.ts REACHABILITY_ACTION_KINDS", REACHABILITY_ACTION_KINDS, EXPECTED_VERBS],
    ["action-effects.ts EFFECT_VERBS", EFFECT_VERBS, [...EXPECTED_VERBS, ...EXPECTED_POINTER_ONLY_VERBS]],
    ["the ScreenActionKind type", Object.keys(TYPE_PIN), EXPECTED_VERBS],
  ];

  it.each(lists)("%s", (name, actual, expected) => {
    expect(drift(name, actual, expected)).toEqual([]);
  });

  it("a recorded screen action parses with each fixed verb and with no other", () => {
    for (const kind of EXPECTED_VERBS) expect(screenActionSchema.safeParse({ kind }).success).toBe(true);
    for (const kind of [...EXPECTED_POINTER_ONLY_VERBS, "navigate", "approve", ""]) expect(screenActionSchema.safeParse({ kind }).success).toBe(false);
  });

  it("a computer-use action parses with each fixed verb and with no other", () => {
    for (const verb of EXPECTED_VERBS) expect(computerUseActionSchema.safeParse({ verb }).success).toBe(true);
    for (const verb of [...EXPECTED_POINTER_ONLY_VERBS, "navigate", "approve", ""]) expect(computerUseActionSchema.safeParse({ verb }).success).toBe(false);
  });
});
