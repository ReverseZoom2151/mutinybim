/**
 * @jest-environment node
 *
 * #275: `withoutPrivateNote` is what a script's slice holds of a governance
 * record: the record without its org-scoped `privateNote`, the stored one
 * untouched.
 */
import { asElementId, withoutPrivateNote, type BimElement } from "../src";

function record(kind: string, field: string, body: Record<string, unknown>): BimElement {
  return { id: asElementId(`${kind}-1`), version: 1, authoredRev: {}, kind, [field]: body } as unknown as BimElement;
}

describe("withoutPrivateNote (#275)", () => {
  it.each([
    ["determination", "determination"],
    ["rule", "rule"],
    ["requirement_state", "state"],
  ])("leaves the privateNote out of a %s and keeps the rest", (kind, field) => {
    const stored = record(kind, field, { publicNote: "shared words", privateNote: "internal words", other: 1 });
    const read = withoutPrivateNote(stored) as unknown as Record<string, Record<string, unknown>>;
    expect(read[field]).toEqual({ publicNote: "shared words", other: 1 });
    expect((stored as unknown as Record<string, Record<string, unknown>>)[field]?.privateNote).toBe("internal words");
  });

  it("returns the same element when there is nothing to leave out", () => {
    const plain = record("determination", "determination", { publicNote: "shared words" });
    expect(withoutPrivateNote(plain)).toBe(plain);
    const part = { id: asElementId("p-1"), version: 1, authoredRev: {}, kind: "part", privateNote: "not a record field" } as unknown as BimElement;
    expect(withoutPrivateNote(part)).toBe(part);
  });
});
