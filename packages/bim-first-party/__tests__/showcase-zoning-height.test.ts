// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-137: Lot M-1's zoning envelope up to its 75 ft height cap,
 * with two massing options checked live against it. The bar is within the
 * cap and the podium and tower is 12 ft over, the same figure C-121's massing
 * fit reads. Deleting the tower's top storeys and roof brings it under the
 * cap on the printed page, and an undo puts it back.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateMassingFit, evaluateZoningEnvelope } from "@permitzip/bim-pack-civil";
import { massingFitInput } from "../src/seed/showcase-massing-options";
import { ZONING_HEIGHT_BLOCKS, ZONING_HEIGHT_SHEET, showcaseZoningHeightInput } from "../src/seed/showcase-zoning-height";

installFirstPartyAddOns();

const FT = 304.8;

function block(m: ModelState, id: string): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[id];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error(`C-137 has no block ${id}`);
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ZONING_HEIGHT_SHEET, { projectName: "Showcase" }));

describe("Showcase C-137: zoning envelope height and massing", () => {
  const model = createShowcaseDemoModel();

  it("prints the cap, the solid and each option's height against it, agreeing with the massing fit", () => {
    expect(model.elements[ZONING_HEIGHT_SHEET]).toMatchObject({ kind: "sheet", number: "C-137" });
    const tower = evaluateZoningEnvelope(model, showcaseZoningHeightInput("massing-opt-tower"), WHOLE_MODEL_READ_SCOPE);
    const fit = evaluateMassingFit(model, massingFitInput("massing-opt-tower"), WHOLE_MODEL_READ_SCOPE);
    if ("refused" in tower || "refused" in fit) throw new Error("refused");
    expect(tower).toMatchObject({ state: "derived", drawn: { fit: "matches" }, massing: { result: "outside" } });
    expect(Math.round((tower.massing?.overMm ?? 0) / FT)).toBe(12);
    expect(tower.massing?.overMm).toBe(fit.breaches.find((b) => b.control === "height")?.overMm);

    const bar = block(model, ZONING_HEIGHT_BLOCKS.bar);
    expect(bar).toContain("Height cap | 75 ft |");
    expect(bar).toContain("Measured from | lowest floor");
    expect(bar).toContain("Envelope solid |");
    expect(bar).toContain("within the cap");
    const text = block(model, ZONING_HEIGHT_BLOCKS.tower);
    expect(text).toContain("12 ft over the 75 ft height cap");
    expect(text).toContain("OVER by 12 ft");
    const svg = page(model);
    expect(svg).toContain("OPTION C: PODIUM AND TOWER (LIVE FROM THE LOT AND ITS SLABS)");
    expect(sheetProof(model, ZONING_HEIGHT_SHEET).findings.filter((f) => f.kind === "viewport_overlap" || f.kind === "viewport_overhang")).toEqual([]);
  });

  it("follows the tower losing its top storeys, and an undo", () => {
    const change = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const out = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c137-" + command.type, baseRevision: head.revision, actor: { id: "c137", name: "Massing", kind: "human" }, command,
      }, () => "2026-12-29T12:00:00.000Z", history));
      if (!out.ok) throw new Error(out.error.message);
      return out;
    };
    // Storeys 5 to 7 and the roof go: the top is storey 4 at 43 ft above the lowest floor, under the cap.
    const { model: lower, changeset } = change(model, { type: "delete_elements", ids: ["massing-opt-tower-s5", "massing-opt-tower-s6", "massing-opt-tower-s7", "massing-opt-tower-roof"], policy: "disconnect" } as Command);
    expect(block(lower, ZONING_HEIGHT_BLOCKS.tower)).toContain("within the 75 ft height cap");
    expect(block(lower, ZONING_HEIGHT_BLOCKS.tower)).not.toContain("OVER by");
    const { model: undone } = change(lower, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(block(undone, ZONING_HEIGHT_BLOCKS.tower)).toContain("OVER by 12 ft");
  });
});
