// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

describe("Showcase E-001 suggested next commands exercise (#5283)", () => {
  const model = createShowcaseDemoModel();

  it("names the example and its privacy limit, and overlaps nothing", () => {
    const note = JSON.stringify(model.elements["note-e001-type-undo-demo"]);
    expect(note).toContain("SHOWCASE EXERCISE: SUGGESTED NEXT COMMANDS FROM YOUR OWN SAVES");
    expect(note).toContain("run suggest-next-commands (read-only)");
    expect(note).toContain("No one else's saves or ids are read.");
    expect(sheetProof(model, "sheet-e001").findings).toEqual([]);
  });
});
