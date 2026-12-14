/** @jest-environment node */
import { resolve } from "node:path";
import { exportIfc, readStep, danglingReferences } from "@permitzip/bim-ifc";
import { layerSetOf } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample } from "../src/examples";

it("exports the layered-assembly wall as a material set on its type and usage on its occurrence", async () => {
  const { model } = await runExample(KIT_EXAMPLE_SOURCES["layered-assembly"]!, { repoRoot: resolve(__dirname, "../../..") });
  const wall = Object.values(model.elements).find(e => e.kind === "wall");
  if (wall?.kind !== "wall") throw new Error("No wall");
  expect(wall.thickness).toBe(120);
  expect(layerSetOf(model.elements, wall)?.layers.map(l => l.thicknessMm)).toEqual([20, 100]);
  const out = exportIfc({ model, project: { id: "example", name: "Example" }, timeStamp: "2026-01-01T00:00:00Z" });
  expect(danglingReferences(readStep(out.text))).toEqual([]);
  expect(out.text.match(/=IFCMATERIALLAYERSET\(/g)).toHaveLength(1);
  expect(out.text.match(/=IFCMATERIALLAYER\(/g)).toHaveLength(2);
  expect(out.text.match(/=IFCRELASSOCIATESMATERIAL\(/g)).toHaveLength(2);
  expect(out.text).toMatch(/IFCMATERIALLAYERSETUSAGE\(#\d+,.AXIS2.,.NEGATIVE.,60\.,\$\)/);
}, 60000);
