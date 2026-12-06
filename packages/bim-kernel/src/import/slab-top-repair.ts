import { parseBranchModelId } from "../branches/types";
import { canonicalJson } from "../canonical";
import { executeCommand, type Command } from "../commands";
import { TrackedReader } from "../model";
import { elementValues } from "../store";
import { elementLevel } from "../surfaces/faces";
import type { ModelState } from "../types";
import type { ImportFieldProbe, ImportObjectEvidenceRow, ImportPlacementRepairPreview } from "./types";

type Converted = Extract<ImportObjectEvidenceRow, { outcome: "converted" }>;
type PlacementCommand = Extract<Command, { type: "set_element_placement" }>;

/** Test the normal native edit against the exact saved head before suggesting an isolated vertical repair. */
export function checkImportSlabTopRepair(
  branch: ModelState,
  sourceVersion: string,
  row: Converted,
  probes: readonly ImportFieldProbe[],
  actorId: string,
): { readonly preview: ImportPlacementRepairPreview; readonly command: PlacementCommand } | { readonly preview?: never; readonly command?: never } | null {
  const measured = probes.find((probe) => probe.kind === "slab-top-elevation");
  if (!measured || !parseBranchModelId(branch.modelId)) return null;
  const slab = branch.elements[row.elementId];
  if (slab?.kind !== "slab" || slab.placement || slab.locked ||
      slab.provenance?.ifcGlobalId !== row.sourceId || slab.provenance.source !== sourceVersion ||
      !Number.isFinite(slab.thickness) || slab.thickness <= 0 ||
      new TrackedReader(branch).hostedOn(slab.id).length !== 0) return null;
  // A line can follow a floor even without an explicit relation to this slab.
  // Leave these proposals to manual coordination rather than moving its neighbour implicitly.
  const related = elementValues(branch.elements).some((el) => {
    if ("provenance" in el && el.id !== slab.id &&
        el.provenance?.source === sourceVersion && el.provenance.ifcGlobalId === row.sourceId) return true;
    if (!("placement" in el) || el.placement?.kind !== "line") return false;
    return [el.placement.baseSurface, el.placement.topSurface].some((surface) => surface &&
      (surface.elementId === slab.id || (!surface.elementId && ["floor", "structure"].includes(surface.to))));
  });
  if (related) return null;
  const level = elementLevel(branch.elements, slab);
  if (!level) return null;
  const target = measured.sourceElevation.value;
  const current = level.elevationMm; // Unplaced native flat slab: its top is exactly its storey elevation.
  const offset = Number((target - current).toFixed(6));
  if (!Number.isInteger(offset) || Math.abs(offset) < 1 || Math.abs(offset) > 1000) return null;
  const command: PlacementCommand = {
    type: "set_element_placement", elementId: slab.id,
    placement: { kind: "area", levelId: level.id, outline: [...slab.outline], vertical: "top", offsetMm: offset },
  };
  const result = executeCommand(branch, command, { actorId });
  if (!result.ok || result.changedIds.length !== 1 || result.changedIds[0] !== slab.id ||
      result.removedIds.length || result.addedConnections.length || result.removedConnections.length) return {};
  const after = result.model.elements[slab.id];
  if (canonicalJson(after) !== canonicalJson({ ...slab, placement: command.placement })) return {};
  return { command, preview: {
    kind: "slab-top", branchModelId: branch.modelId, revision: branch.revision, unit: "mm",
    currentElevation: current, sourceElevation: target, offsetAboveLevel: offset,
  } };
}
