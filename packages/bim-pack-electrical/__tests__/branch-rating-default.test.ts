/**
 * @jest-environment node
 *
 * A breaker rating the engine filled in says so (Mike's idea bank #236). A
 * circuit made without a rating got the usual 20 A branch breaker, saved as
 * `{ ratingA: 20 }`: exactly what a stated 20 A looks like, so a panel
 * directory that says 15 A could disagree with the model unnoticed.
 *
 * Now the link records `ratingSource: "default"` beside the rating, a lint
 * rule lists those circuits, and stating the rating clears the mark.
 *
 * Fails on the previous code: the default rating carried no source, and no
 * rule named it.
 */
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { fieldText, parseCommand, serviceLinkRating, withUpgradePolicy, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { DEFAULT_BRANCH_BREAKER_A, ELECTRICAL_LINT_RULES, planEditCircuit, panelSchedule } from "../src";
import { Building, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function link(b: Building, id: string): ServiceLink {
  const el = b.el(id);
  if (el.kind !== "service_link") throw new Error(`${id} is not a link`);
  return el;
}

function defaultRatings(m: ModelState): string[] {
  const engine = new LintEngine([...ELECTRICAL_LINT_RULES]);
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "branch-rating-default").flatMap((f) => [...f.elementIds]).sort();
}

function twoDoorCircuits(): Building {
  const b = referenceDistribution();
  b.place("op1", "receptacle", { voltage: 120, load_va: 360 }, "DO-1");
  b.place("op2", "receptacle", { voltage: 120, load_va: 360 }, "DO-2");
  b.ok({ type: "create_service_link", linkId: "c-stated", sourceId: "l1", positions: [1], members: [{ elementId: "op1" }], electrical: { ratingA: 15 } });
  b.ok({ type: "create_service_link", linkId: "c-default", sourceId: "l1", positions: [3], members: [{ elementId: "op2" }] });
  return b;
}

describe("a breaker rating the engine filled in says so", () => {
  it("marks the default rating, and records a supplied one separately", () => {
    const b = twoDoorCircuits();
    expect(link(b, "c-default").electrical).toEqual({ ratingA: DEFAULT_BRANCH_BREAKER_A, ratingSource: "default" });
    expect(link(b, "c-stated").electrical).toEqual({ ratingA: 15, ratingSource: "provided" });
    b.valid();
  });

  it("lists the circuit with the default rating, and not the one with a stated rating", () => {
    const b = twoDoorCircuits();
    const found = defaultRatings(b.head);
    expect(found).toContain("c-default");
    expect(found).not.toContain("c-stated");
  });

  it("drops the mark once somebody states the rating, even the same 20 A", () => {
    const b = twoDoorCircuits();
    b.ok({ type: "edit_service_link", linkId: "c-default", electrical: { ratingA: 20 } });
    expect(link(b, "c-default").electrical).toEqual({ ratingA: 20, ratingSource: "provided" });
    expect(defaultRatings(b.head)).not.toContain("c-default");
  });

  it("keeps the mark through an edit that leaves the rating alone, and when a link is made again from the stored one", () => {
    const b = twoDoorCircuits();
    b.ok({ type: "edit_service_link", linkId: "c-default", electrical: { lengthFt: 40 } });
    const stored = link(b, "c-default");
    expect(stored.electrical).toEqual({ ratingA: 20, ratingSource: "default", lengthFt: 40 });
    b.ok({ type: "delete_elements", ids: ["c-default"], policy: "cascade" });
    b.ok({ type: "create_service_link", linkId: "c-again", sourceId: "l1", positions: [3], members: [{ elementId: "op2" }], ...(stored.electrical ? { electrical: stored.electrical } : {}) });
    expect(link(b, "c-again").electrical).toEqual({ ratingA: 20, ratingSource: "default", lengthFt: 40 });
  });

  it("shows sources on the panel and in fields, including legacy links", () => {
    const b = twoDoorCircuits();
    expect(fieldText(b.head.elements, "c-default", "rating_source")).toBe("default");
    expect(fieldText(b.head.elements, "c-stated", "rating_source")).toBe("provided");
    expect(panelSchedule(b.head.elements, "l1")?.circuits).toContainEqual(expect.objectContaining({ linkId: "c-default", ratingSource: "default" }));
    const legacy = { ...link(b, "c-default"), electrical: { ratingA: 20 } };
    expect(fieldText({ ...b.head.elements, [legacy.id]: legacy }, legacy.id, "rating_source")).toBe("unknown");
    expect(planEditCircuit(b.head, "c-default", { ratingA: 20 }).ok).toBe(true);
    b.ok({ type: "edit_service_link", linkId: "c-default", electrical: { ratingA: null } });
    expect(link(b, "c-default").electrical).toBeUndefined();
    expect(defaultRatings(b.head)).not.toContain("c-default");
  });

  it("honors the adapter design over a legacy rating and changes its source when confirmed", () => {
    const b = twoDoorCircuits();
    const old = link(b, "c-stated");
    const nested: ServiceLink = { ...old, adapter: "electrical", design: { electrical: { ratingA: 20, ratingSource: "default", lengthFt: 40 } } };
    b.head = { ...b.head, elements: { ...b.head.elements, [old.id]: nested } };
    expect(defaultRatings(b.head)).toContain(old.id);
    expect(fieldText(b.head.elements, old.id, "rating_source")).toBe("default");
    expect(serviceLinkRating(nested)).toEqual({ ratingA: 20, ratingSource: "default" });
    withUpgradePolicy(() => true, () => {
      b.ok({ type: "edit_service_link", linkId: old.id, electrical: { ratingA: 20 } });
      expect(link(b, old.id).design?.electrical).toEqual({ ratingA: 20, ratingSource: "provided", lengthFt: 40 });
      expect(defaultRatings(b.head)).not.toContain(old.id);
      b.ok({ type: "edit_service_link", linkId: old.id, electrical: { ratingA: null } });
      expect(serviceLinkRating(link(b, old.id))).toBeUndefined();
      expect(link(b, old.id).design?.electrical).toEqual({ lengthFt: 40 });
    });
  });

  it("keeps a nameplate rating distinct from a numerically equal fallback", () => {
    const b = twoDoorCircuits();
    b.place("op3", "mech3", { voltage: 460, load_va: 2400, mocp: 20 }, "DO-3");
    b.ok({ type: "create_service_link", linkId: "c-mocp", sourceId: "h1", positions: [1, 3, 5], members: [{ elementId: "op3" }] });
    expect(link(b, "c-mocp").electrical).toEqual({ ratingA: 20, ratingSource: "equipment" });
    expect(defaultRatings(b.head)).not.toContain("c-mocp");
    expect(parseCommand({ type: "create_service_link", linkId: "broken", sourceId: "l1", positions: [7], members: [], electrical: { ratingSource: "default" } }).success).toBe(false);
  });

  it("refuses an edit that tries to set the mark: only the engine writes it", () => {
    // The command schema (what the model server checks every incoming command against) has no such edit field.
    const parsed = parseCommand({ type: "edit_service_link", linkId: "c-stated", electrical: { ratingSource: "default" } });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? "" : JSON.stringify(parsed.error.issues)).toMatch(/ratingSource/);
    expect(parseCommand({ type: "edit_service_link", linkId: "c-stated", electrical: { ratingA: 15 } }).success).toBe(true);
  });
});
