/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { FIXTURE_FAKE_SECRETS, fixturePage, hasFixturePage } from "../src/fixture/page";
import { FIXTURE_SCENARIOS, isCurrentRefusalCode, PLANNED_REFUSAL_CODES } from "../src/fixture/scenarios";
import { REFUSAL_CODES } from "../src/refusal";

const RUN = "0123456789abcdef0123456789abcdef";

describe("fixture scenarios (#3513, first slice)", () => {
  it("covers issue scenarios 1, 2, 4, 8 and 9 with unique ids", () => {
    expect([...new Set(FIXTURE_SCENARIOS.map((s) => s.issueNumber))].sort((a, b) => a - b)).toEqual([1, 2, 4, 8, 9]);
    const ids = FIXTURE_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,64}$/);
  });

  it("gives every scenario a page that holds its target control", () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      expect(hasFixturePage(scenario.id)).toBe(true);
      expect(fixturePage(scenario, RUN)).toContain(`data-fx="${scenario.target}"`);
    }
  });

  it("names a refusal that exists or is planned, and never keeps a code in both lists", () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      if (scenario.expect.kind !== "refused") continue;
      const code: string = scenario.expect.code;
      expect(isCurrentRefusalCode(code) || (PLANNED_REFUSAL_CODES as readonly string[]).includes(code)).toBe(true);
    }
    expect(PLANNED_REFUSAL_CODES.filter((code) => (REFUSAL_CODES as readonly string[]).includes(code))).toEqual([]);
  });

  it("builds pages that are offline: no address outside the page's own origin", () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      const html = fixturePage(scenario, RUN);
      expect(html).not.toMatch(/(https?:|wss?:)?\/\/[a-z0-9]/i);
      expect(html).not.toMatch(/<(iframe|img|link|object|embed)\b/i);
    }
  });

  it("puts the fake secrets only in the secret-fields page, and only as field values", () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      const html = fixturePage(scenario, RUN);
      for (const value of Object.values(FIXTURE_FAKE_SECRETS)) {
        const uses = html.split(value).length - 1;
        expect(uses).toBe(scenario.id === "secret-fields" ? 1 : 0);
        if (uses) expect(html).toContain(`value="${value}"`);
      }
    }
  });

  it("refuses a run token that is not 32 hex characters", () => {
    expect(() => fixturePage(FIXTURE_SCENARIOS[0]!, "\"><script>")).toThrow(/32 hex/);
  });
});
