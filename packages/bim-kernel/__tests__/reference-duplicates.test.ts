import { reviewPossiblePdfDuplicates, type Vec2 } from "../src";

type Candidate = Parameters<typeof reviewPossiblePdfDuplicates>[0][number];
const point = (x: number, y: number): Vec2 => ({ x, y });
const source = { provider: "local", ref: "floor-plan", page: 1, digest: `sha256:${"f".repeat(64)}`, name: "Synthetic floor plan" };
const row = (id: string, points: readonly Vec2[], changes: Partial<Candidate> = {}): Candidate => ({
  underlayId: "underlay", id, label: id, status: "accepted", source, pageSize: point(200, 200),
  calibration: { mmPerUnit: 10 }, kind: "length", unit: "m", points, ...changes,
});
const run = (rows: readonly Candidate[]) => reviewPossiblePdfDuplicates(rows).findings.map(({ evidence, a, b }) => [evidence, a.id, b.id]);
const rect = (x: number, y: number, size: number) => [point(x, y), point(x + size, y), point(x + size, y + size), point(x, y + size)];

it("flags positive path re-use (including a reversed partial trace) but not a crossing, endpoint, or parallel path", () => {
  const horizontal = row("A", [point(2, 1), point(10, 1)]);
  const shared = row("B", [point(9, 1), point(5, 1), point(5, 3)]);
  const crossing = row("C", [point(4, 0), point(4, 6)]);
  const endpoint = row("D", [point(10, 1), point(14, 1)]);
  const near = row("E", [point(2, 1.00001), point(10, 1.00001)]);
  const rows = [horizontal, shared, crossing, endpoint, near];
  expect(run(rows)).toEqual([["shared-segment", "A", "B"]]);
  expect(run([...rows].reverse())).toEqual(run(rows));
});

it("requires a point in common for a count, not the same count or bounds", () => {
  const opts = { kind: "count", unit: "ea" } as const;
  expect(run([
    row("A", [point(0, 0), point(20, 20)], opts),
    row("B", [point(20, 20), point(40, 0)], opts),
    row("C", [point(0, 20), point(20, 0)], opts),
  ])).toEqual([["shared-pick", "A", "B"]]);
});

it("requires real positive filled overlap and preserves precise notches and reversed outlines", () => {
  const area = { kind: "area", unit: "m2" } as const;
  const u = row("A", [point(0, 0), point(12, 0), point(12, 12), point(9, 12), point(9, 3), point(3, 3), point(3, 12), point(0, 12)], area);
  const inNotch = row("B", rect(4, 6, 2), area);
  const partial = row("C", rect(8, 8, 2).reverse(), area);
  const touches = row("D", rect(2, 12, 2), area);
  expect(run([u, inNotch, partial, touches])).toEqual([["overlapping-area", "A", "C"]]);
  expect(run([row("E", rect(40, 40, 0.01), area), row("F", rect(40.005, 40.005, 0.01), area)]))
    .toEqual([["overlapping-area", "E", "F"]]);
  // Their bounding boxes overlap, but the polygons share only a diagonal edge.
  expect(run([
    row("G", [point(0, 0), point(12, 0), point(12, 12)], area),
    row("H", [point(0, 0), point(12, 12), point(0, 12)], area),
  ])).toEqual([]);
});

it("keeps scale, units, source identities and incomplete review status separate", () => {
  const path = [point(0, 0), point(6, 0)], first = row("A", path);
  const same = row("B", path, { underlayId: "other-underlay" });
  const differences: Partial<Candidate>[] = [
    { source: { ...source, provider: "elsewhere" } }, { source: { ...source, ref: "other" } },
    { source: { ...source, page: 2 } }, { source: { ...source, digest: `sha256:${"a".repeat(64)}` } },
    { pageSize: point(199, 200) }, { calibration: { mmPerUnit: 9 } }, { unit: "ft" },
    { status: "unverified" }, { status: "pending" }, { status: "omitted" }, { status: "stale" },
  ];
  expect(run([first, same])).toEqual([["shared-segment", "B", "A"]]);
  for (const change of differences) expect(run([first, row("C", path, change)])).toEqual([]);
  expect(reviewPossiblePdfDuplicates([first, row("D", path, { calibration: undefined })]).uncheckable).toBe(1);
});

it("reports when a deterministic scan limit is reached instead of implying that everything was compared", () => {
  const repeated = Array.from({ length: 60 }, (_, i) => row(String(i).padStart(3, "0"), [point(0, 0), point(6, 0)]));
  const review = reviewPossiblePdfDuplicates(repeated);
  expect(review.findings).toHaveLength(50);
  expect(review.limited).toBe(true);
  expect(reviewPossiblePdfDuplicates([...repeated].reverse())).toEqual(review);
  const disjoint = Array.from({ length: 200 }, (_, i) => row(String(i), [point(0, i), point(6, i)]));
  expect(reviewPossiblePdfDuplicates(disjoint)).toMatchObject({ findings: [], limited: true });
  const manyVertices = Array.from({ length: 100 }, (_, i) => point(50 + Math.cos(i * Math.PI / 50) * 20, 50 + Math.sin(i * Math.PI / 50) * 20));
  const area = { kind: "area", unit: "m2" } as const;
  expect(reviewPossiblePdfDuplicates([row("complex-1", manyVertices, area), row("complex-2", manyVertices, area)]))
    .toMatchObject({ findings: [], limited: true });
});
