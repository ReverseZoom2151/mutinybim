// Idea 180: the kit reads fire ratings as durations through units.duration / units.sameDuration.
import { units } from "../src";

describe("units.duration and units.sameDuration (idea 180)", () => {
  it("reads a written rating as minutes and keeps the text", () => {
    expect(units.duration("1-hour")).toEqual({ s: "minutes", minutes: 60, source: "1-hour", unit: "h" });
    expect(units.duration("90")).toEqual({ s: "no_unit", number: 90, source: "90" });
  });

  it("matches 60 min and 1 h, and nothing against a bare number", () => {
    expect(units.sameDuration("60 min", "1 h")).toBe(true);
    expect(units.sameDuration("90", "90 min")).toBe(false);
  });
});
