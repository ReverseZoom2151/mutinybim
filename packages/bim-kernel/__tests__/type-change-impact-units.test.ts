/**
 * @jest-environment node
 *
 * previewTypeChangeImpact (idea #35) says what unit each number is in, and
 * compares connector numbers unrounded: a change smaller than any rounding is
 * still reported.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, exampleFloorDrain, previewTypeChangeImpact, type ModelState } from "../src";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function drains(): ModelState {
  let m: ModelState = { modelId: "type-change-units", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "fd1", typeId: "test.fd", partType: exampleFloorDrain(), levelId: "L1", discipline: "plumbing", position: { x: 10 * FT, y: 10 * FT }, mark: "FD-1" });
  m = run(m, { type: "place_part", partId: "fd2", typeId: "test.fd", levelId: "L1", discipline: "plumbing", position: { x: 20 * FT, y: 10 * FT }, mark: "FD-2" });
  return m;
}

describe("previewTypeChangeImpact: units and unrounded numbers", () => {
  const m = drains();
  const type = m.elements["test.fd"];
  const outlet = type?.kind === "part_type" ? Number(type.definition.typeValues.outlet_diameter) : NaN;

  it("gives each number its quantity and the unit it is stored in", () => {
    const impact = previewTypeChangeImpact(m, { typeId: "test.fd", values: { outlet_diameter: 4 * 25.4 } });
    expect(impact.changed.map((p) => p.mark)).toEqual(["FD-1", "FD-2"]);
    expect(impact.changed[0]?.changes).toEqual([
      { name: "outlet_diameter", label: "Outlet size", kind: "length", unit: "mm", before: outlet, after: 4 * 25.4 },
      { name: "connector:outlet.diameter", label: "Outlet diameter", kind: "length", unit: "mm", before: outlet, after: 4 * 25.4 },
    ]);
  });

  it("reports a connector change inside one rounding step", () => {
    const after = outlet + 0.0004;
    const impact = previewTypeChangeImpact(m, { typeId: "test.fd", values: { outlet_diameter: after } });
    const connector = impact.changed[0]?.changes.find((c) => c.name === "connector:outlet.diameter");
    expect(connector).toEqual({ name: "connector:outlet.diameter", label: "Outlet diameter", kind: "length", unit: "mm", before: outlet, after });
  });
});
