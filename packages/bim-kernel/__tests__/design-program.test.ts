import { compareDesignOption, designOptionSelectedIds, measureDesignOption, prepareDesignProgram, type DesignProgramInput } from "../src/branches/design-options";
import type { BimElement } from "../src/types";

const input: DesignProgramInput = {
  title: "Test", entry: "sketch", unit: "ft2", sources: ["Rev A"], envelopeId: "floor", levelIds: ["L"],
  program: [
    { id: "one", label: "Quiet", minimum: 10, priority: "required", source: "Rev A" },
    { id: "two", label: "Busy", minimum: 15, priority: "preferred", weight: 99, source: "Rev A" },
  ],
  intent: { phase: "Concept", baseRevision: 7,
    systems: [{ id: "water", source: "Rev A", priority: "required" }],
    relations: [{ rule: "keep_apart", first: "one", second: "two", source: "Rev A" }] },
};
const { brief } = prepareDesignProgram(input);
const outline = (x: number, y = 0, width = 2000) => [{ x, y }, { x: x + width, y }, { x: x + width, y: y + 2000 }, { x, y: y + 2000 }];
const model = (x: number, y = 0) => ({
  site: null, L: { id: "L", kind: "level", elevationMm: 0, name: "Level" },
  floor: { kind: "slab", id: "floor", partition: { level: "L" }, outline: outline(0, 0, 7000) },
  water: { kind: "mep_system", id: "water" },
  one: { id: "one", kind: "room", partition: { level: "L" }, outline: outline(0) },
  two: { id: "two", kind: "room", partition: { level: "L" }, outline: outline(x, y) },
} as unknown as Record<string, BimElement>);
const base = measureDesignOption(brief, model(3000));

test.each(["new", "revise", "existing_drawing", "add_level"] as const)("normalizes %s without changing intake", entry => {
  const result = prepareDesignProgram({ ...input, entry, unit: "m2",
    program: input.program.map(r => ({ ...r, minimum: r.minimum * 0.09290304 })) });
  expect(result.entry).toBe(entry);
  expect(result.sourceUse).toEqual([{ source: "Rev A", spaces: ["one", "two"], systems: ["water"],
    relations: [{ first: "one", second: "two", rule: "keep_apart" }] }]);
  expect(result.brief).toEqual(brief);
  expect(result.briefDigest).toEqual(prepareDesignProgram(input).briefDigest);
  expect(input.program[0]!.minimum).toBe(10);
  expect(designOptionSelectedIds(brief)).toContain("water");
});
test("rejects dangling sources, references and invalid priorities", () => {
  expect(() => prepareDesignProgram({ ...input, sources: ["Rev B"] })).toThrow();
  expect(() => prepareDesignProgram({ ...input, program: input.program.slice(0, 1) })).toThrow();
  expect(() => prepareDesignProgram({ ...input, program: input.program.map(r => ({ ...r, weight: -1 })) })).toThrow();
});
test.each([0, 700, 2000])("full preference points cannot clear a keep-out at %i", x => {
  expect(compareDesignOption(brief, base, measureDesignOption(brief, model(x)))).toMatchObject({
    status: "blocked", score: { earned: 99, possible: 99 }, relations: [{ status: "missed" }],
  });
});
test("absent system, unread room and changed weights cannot pass", () => {
  expect(compareDesignOption(brief, base, measureDesignOption(brief, { ...model(3000), water: null })).status).toBe("blocked");
  expect(compareDesignOption(brief, base, measureDesignOption(brief, { ...model(3000), two: undefined })).status).toBe("unreviewed");
  const changed = prepareDesignProgram({ ...input, program: input.program.map(r => r.priority === "preferred" ? { ...r, weight: 1 } : r) });
  expect(compareDesignOption(changed.brief, base, base).status).toBe("unreviewed");
});
test("a missed adjacency stays visible and a point does not earn shared-edge points", () => {
  const adjacent = prepareDesignProgram({ ...input, intent: { ...input.intent, relations: [
    { rule: "shared_edge", first: "one", second: "two", source: "Rev A", weight: 1 },
  ] } }).brief;
  const check = (x: number, y: number) => {
    const m = measureDesignOption(adjacent, model(x, y));
    return compareDesignOption(adjacent, m, m);
  };
  expect(check(3000, 0)).toMatchObject({ status: "compared", score: { earned: 99, possible: 100 }, relations: [{ status: "missed" }] });
  expect(check(2000, 2000).score?.earned).toBe(99);
  expect(check(2000, 0).score?.earned).toBe(100);
  expect(check(0, 0).score?.earned).toBe(99);
});

test("a second level ID at the same elevation cannot clear a hard keep-out", () => {
  const b = prepareDesignProgram({ ...input, levelIds: ["L", "other"] }).brief;
  const m = model(0);
  const review = measureDesignOption(b, { ...m,
    other: { ...m.L, id: "other", name: "Other" } as BimElement,
    two: { ...m.two, partition: { level: "other" } } as BimElement });
  expect(compareDesignOption(b, review, review)).toMatchObject({
    status: "unreviewed", relations: [{ status: "unreviewed" }], score: { earned: 99, possible: 99 },
  });
});
