/**
 * @jest-environment node
 *
 * MutinyBench (#220) RJ-01 and SZ-13: Sonnet and Haiku left a duct branch
 * open and told the person the kit can't cap it. `capEnd: true` on the route
 * does it (the kernel places the system's cap, duct.cap.flat), but what the
 * agents searched for led to the connector end types, to routes.fittingTypes
 * (which lists duct.cap.flat with no word on how to place it) or to no
 * command at all. These are the agents' own queries and guessed command names
 * from the traces: each now leads to the cap. The recipe's example caps a
 * branch (run end to end in bim-mcp's core-only-tasks), and the lint recipe
 * no longer says bim_validation_issues lists open ends (it doesn't).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_ENTRIES, KIT_RECIPES, nearCommandNames, nearTopicNames, searchReference, type ReferenceHit } from "../src";

const CAP_RECIPE = "Cap an open duct or pipe end";

/** A hit that leads to capping: the cap recipe, or a function or command that says which of its options caps. */
const leadsToCap = (h: ReferenceHit | undefined) => h !== undefined && (h.name === CAP_RECIPE || ("options" in h && (h.options ?? []).includes("capEnd")));

describe("reference-finds-caps", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each([
    "cap duct end",
    "cap a branch end duct",
    "routes.round open end blank off cap plug",
    "fittingTypes duct cap end fitting",
    "fitting type end of run place fitting at open end",
    "ctx.edit command create run_fitting end cap duct.cap.flat",
    "cap duct end plug",
    "cap open end of duct",
    "end cap fitting closed end",
    "place end cap on open run end duct.cap.flat command",
    "RouteSpec fields end cap capped open end",
    "cap open duct end",
    "end cap fitting open end",
  ])('the agents\' search "%s" leads with the cap', (query) => {
    const hit = searchReference(query)[0];
    expect(leadsToCap(hit) ? "cap" : hit?.name).toBe("cap");
  });

  it.each(["create_run_fitting", "cap_run_end", "cap_run", "cap_open_end", "place_cap", "place_fitting"])("a guessed command %s points at route_run (capEnd) or the cap recipe", (guess) => {
    const near = [...nearCommandNames(guess), ...nearTopicNames(guess)];
    expect(near.includes("route_run") || near.includes(CAP_RECIPE) ? "found" : near.join(", ")).toBe("found");
  });

  it("routes.fittingTypes says a cap isn't placed on its own and names capEnd", () => {
    const summary = KIT_ENTRIES.find((e) => e.name === "routes.fittingTypes")?.summary ?? "";
    expect(summary).toContain("capEnd: true");
  });

  it("the lint recipe no longer says bim_validation_issues lists open ends, and says how to close one", () => {
    const steps = KIT_RECIPES.find((r) => r.name === "Checks and lint")?.steps.join(" ") ?? "";
    expect(steps).not.toContain("(an open end,");
    expect(steps).toContain("capEnd: true");
  });

  it("the cap recipe uses the routes that take capEnd, and its example sets it on the branch", () => {
    const recipe = KIT_RECIPES.find((r) => r.name === CAP_RECIPE);
    expect(recipe?.uses).toEqual(expect.arrayContaining(["routes.branch", "routes.along"]));
    expect(recipe?.example).toMatch(/routes\.branch\(ctx, \{[^\n]*capEnd: true/);
  });
});
