import { parseBranchModelId } from "../branches/types";
import { executeCommand, type Command } from "../commands";
import { TrackedReader } from "../model";
import { editableLinePlacement } from "../placement/top-tie";
import type { ModelState } from "../types";
import type { ImportFieldProbe, ImportObjectEvidenceRow, ImportPlacementRepairPreview } from "./types";

type Converted = Extract<ImportObjectEvidenceRow, { outcome: "converted" }>;
type PlacementCommand = Extract<Command, { type: "set_element_placement" }>;
type CheckedRepair = { readonly preview: ImportPlacementRepairPreview; readonly command: PlacementCommand };

/**
 * Check one plain wall against the native placement command on the finished proposal.
 * The import report is historical, not permission to replay this edit on a later revision.
 * A null result did not need a command. An empty result used the report's one check.
 */
export function checkImportWallBaseRepair(
  branch: ModelState,
  sourceVersion: string,
  row: Converted,
  probes: readonly ImportFieldProbe[],
  actorId: string,
): CheckedRepair | { readonly preview?: never; readonly command?: never } | null {
  const measured = probes.find((probe) => probe.kind === "wall-base-elevation");
  if (!measured || !parseBranchModelId(branch.modelId)) return null;
  const wall = branch.elements[row.elementId];
  if (
    wall?.kind !== "wall" || wall.placement || wall.bodyProfile || wall.locked ||
    wall.provenance?.ifcGlobalId !== row.sourceId || wall.provenance.source !== sourceVersion
  ) return null;
  // Hosted geometry may move with its host without changing a child record.
  if (new TrackedReader(branch).hostedOn(wall.id).length !== 0) return null;
  const placement = editableLinePlacement(wall, branch.elements);
  if (!placement) return null;
  const level = branch.elements[placement.levelId];
  if (level?.kind !== "level") return null;
  const target = measured.sourceElevation.value;
  const current = level.elevationMm; // This flat native wall has no placement or profile offset.
  const offset = Number((target - current).toFixed(6));
  // The existing Base offset control writes whole millimetres. Don't offer a
  // repair it can't reproduce, or turn a large coordination change into a hint.
  if (!Number.isInteger(offset) || Math.abs(offset) < 1 || Math.abs(offset) > 1000) return null;
  const command: PlacementCommand = {
    type: "set_element_placement",
    elementId: wall.id,
    placement: { ...placement, startOffsetMm: offset, endOffsetMm: offset },
  };
  const result = executeCommand(branch, command, { actorId });
  if (
    !result.ok || result.changedIds.length !== 1 || result.changedIds[0] !== wall.id ||
    result.removedIds.length || result.addedConnections.length || result.removedConnections.length
  ) return {};
  const after = result.model.elements[wall.id];
  if (
    after?.kind !== "wall" || after.placement?.kind !== "line" ||
    after.height !== wall.height || after.thickness !== wall.thickness ||
    after.start.x !== wall.start.x || after.start.y !== wall.start.y || after.end.x !== wall.end.x || after.end.y !== wall.end.y ||
    after.placement.startOffsetMm !== offset || after.placement.endOffsetMm !== offset
  ) return {};
  return { command, preview: {
    kind: "wall-base", branchModelId: branch.modelId, revision: branch.revision, unit: "mm",
    currentElevation: current, sourceElevation: target, offsetAboveLevel: offset,
  } };
}
