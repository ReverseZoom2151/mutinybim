// SPDX-License-Identifier: Apache-2.0
import { asElementId, mergePipeDesign, type ElementId, PIPE_DESIGN_DEFAULTS, type MepSystem, type ModelState, type PipeDesign } from "@permitzip/bim-kernel";
import { plumbingSettingsId, projectPlumbingSettings } from "./plumbing-catalog";

/** Heating and chilled water supply and return: sized from each pipe's flow. */
export const SIZED_HYDRONIC: ReadonlySet<string> = new Set(["hydronic_supply", "hydronic_return", "heating_water_supply", "heating_water_return", "chilled_water_supply", "chilled_water_return"]);

/** Water at this temperature unless the system says: a heating loop hot, a chilled water loop cold. PermitZIP design defaults, verify. */
const HYDRONIC_WATER_TEMP_F: Readonly<Record<string, number>> = { heating_water_supply: 180, heating_water_return: 180, chilled_water_supply: 44, chilled_water_return: 44 };

/** Use the same fluid and friction model when checking the installed pipe and choosing a new size. */
export function hydronicPipeDesign(elements: ModelState["elements"], system: MepSystem, firm?: PipeDesign) {
  const own = system.design?.pipe;
  const project = projectPlumbingSettings(elements).hydronicSizing;
  const frictionMethod = own?.frictionMethod ?? project?.frictionMethod ?? firm?.frictionMethod ?? "darcy";
  const waterTempF = own?.waterTempF ?? firm?.waterTempF ?? HYDRONIC_WATER_TEMP_F[system.systemKind] ?? PIPE_DESIGN_DEFAULTS.waterTempF;
  return { own, project, design: { ...mergePipeDesign(firm, own), frictionMethod, waterTempF } };
}

/** A coil's flow may live on its type. Include the project's settings even before the first override. */
export function hydronicReads(elements: ModelState["elements"], ids: readonly string[], reads = new Set<ElementId>()) {
  reads.add(plumbingSettingsId());
  for (const id of ids) {
    reads.add(asElementId(id));
    const el = elements[id];
    if (el?.kind === "part") reads.add(el.typeId);
  }
  return reads;
}
