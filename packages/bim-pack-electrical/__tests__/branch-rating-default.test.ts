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
import { parseCommand, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { DEFAULT_BRANCH_BREAKER_A, ELECTRICAL_LINT_RULES } from "../src";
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
  it("marks the default rating, and leaves a stated one unmarked", () => {
    const b = twoDoorCircuits();
    expect(link(b, "c-default").electrical).toEqual({ ratingA: DEFAULT_BRANCH_BREAKER_A, ratingSource: "default" });
    expect(link(b, "c-stated").electrical).toEqual({ ratingA: 15 });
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
    expect(link(b, "c-default").electrical).toEqual({ ratingA: 20 });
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

  it("refuses an edit that tries to set the mark: only the engine writes it", () => {
    // The command schema (what the model server checks every incoming command against) has no such edit field.
    const parsed = parseCommand({ type: "edit_service_link", linkId: "c-stated", electrical: { ratingSource: "default" } });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? "" : JSON.stringify(parsed.error.issues)).toMatch(/ratingSource/);
    expect(parseCommand({ type: "edit_service_link", linkId: "c-stated", electrical: { ratingA: 15 } }).success).toBe(true);
  });
});
