/**
 * @jest-environment node
 *
 * Every built-in panelboard and switchboard carries its NEC 110.26(A)(1)
 * working space, so the clash check flags equipment put in front of it
 * (issue #276). The main-breaker panelboards and the load center (LP-1 in
 * the electrical-room example) had none: equipment in front of them was
 * never flagged, while the same thing in front of the MLO panelboard was.
 */
import { electricalStarterTypes } from "@permitzip/bim-pack-electrical";

const IN = 25.4;
const types = electricalStarterTypes("1.0.0");
const def = (id: string) => {
  const t = types.find((x) => x.id === id);
  if (!t) throw new Error(`no built-in ${id}`);
  return t.definition;
};
const workingSpace = (id: string) => def(id).clearances?.find((z) => z.purpose === "working_space");

describe("built-in panels carry their NEC 110.26 working space", () => {
  it.each(["builtin:panelboard-225-mcb@1", "builtin:panelboard-225-480-mcb@1", "builtin:panelboard-125-208-1ph@1", "builtin:panelboard-225-480@1", "builtin:switchboard-800-480@1"])("%s has a working space zone", (id) => {
    expect(workingSpace(id)).toMatchObject({ id: "working_space", purpose: "working_space", fromFloor: true, height: 78 * IN, cite: "NEC 110.26(A)(1)" });
  });

  it("the main-breaker panel's zone is the MLO panel's at the same voltage and size", () => {
    expect(workingSpace("builtin:panelboard-225-480-mcb@1")).toEqual(workingSpace("builtin:panelboard-225-480@1"));
  });

  it("is 36 in. deep at 208 V and 42 in. at 480 V, and at least 30 in. wide", () => {
    expect(workingSpace("builtin:panelboard-225-mcb@1")).toMatchObject({ depth: 36 * IN, width: 30 * IN });
    expect(workingSpace("builtin:panelboard-225-480-mcb@1")).toMatchObject({ depth: 42 * IN, width: 30 * IN });
    // The 14¼ in. load center still gets the 30 in. minimum width.
    expect(workingSpace("builtin:panelboard-125-208-1ph@1")).toMatchObject({ depth: 36 * IN, width: 30 * IN });
  });
});
