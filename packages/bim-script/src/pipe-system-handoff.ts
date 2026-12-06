import { canonicalJson, diagramSelectionIndex, evaluateDiagram, measureElement, sha256HexOf, type ModelState, type RunPoint } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { onWorkingWithTouched, sliceOf } from "./working";

export interface PipeSystemHandoffSpec {
  /** Exact saved context for all three reads. */
  readonly modelId: string;
  readonly revision: number;
  readonly systemId: string;
  readonly diagramId: string;
  /** At most 16 exact native pipe segment IDs. Never expanded from the system. */
  readonly pipeIds: readonly string[];
}

const NOT_EVALUATED = ["sizing_and_capacity", "fabrication_cut_length", "rates_and_procurement", "rendered_plan_or_3d_file"] as const;
const digest = (v: unknown) => `sha256:${sha256HexOf(canonicalJson(v))}`;

function selectedPipeHandoff(model: ModelState, spec: PipeSystemHandoffSpec) {
  const unavailable = (reason: string) => ({ status: "unavailable" as const, reason });
  if (model.revision !== spec.revision || model.modelId !== spec.modelId) return unavailable("Read the exact saved model copy and revision again.");
  if (!spec.pipeIds.length || spec.pipeIds.length > 16 || new Set(spec.pipeIds).size !== spec.pipeIds.length) {
    return unavailable("Select one to sixteen distinct native pipe IDs.");
  }
  const system = model.elements[spec.systemId];
  const view = model.elements[spec.diagramId];
  if (system?.kind !== "mep_system" || system.domain !== "pipe") return unavailable("Read the exact native pipe system.");
  if (view?.kind !== "view" || view.deleted || (view.props?.diagram?.kind !== "plumbing_riser" && view.props?.diagram?.kind !== "plumbing_isometric")) {
    return unavailable("Read an exact live plumbing riser or isometric view.");
  }
  const drawing = evaluateDiagram(model.elements, view);
  if (!drawing) return unavailable("The saved piping diagram could not be evaluated.");
  const selection = diagramSelectionIndex(drawing);

  const items = [...spec.pipeIds].sort().map((id) => {
    const pipe = model.elements[id];
    if (pipe?.kind !== "run_segment" || pipe.domain !== "pipe") return { id, status: "unread_or_not_pipe" } as const;
    if (pipe.systemId !== system.id) return { id, status: "different_system" } as const;
    if (pipe.flex) return { id, status: "unsupported_geometry" } as const;
    const level = model.elements[pipe.levelId];
    if (level?.kind !== "level") return { id, status: "level_unread" } as const;

    const world = (p: RunPoint) => ({ x: p.x, y: p.y, z: p.z + level.elevationMm });
    const nativeGeometry = { id, levelId: level.id, startMm: world(pipe.start), endMm: world(pipe.end),
      size: pipe.size, insulation: pipe.insulation ?? null };
    const qto = measureElement(model.elements, pipe);
    const lengthRule = qto?.rule.measures.find((rule) => rule.key === "qto.length");
    const length = qto?.values["qto.length"];
    const quantity = typeof length === "number" && Number.isFinite(length) && length > 0 && lengthRule?.kind === "length"
      ? { kind: "modeled_axis_length", value: length, unit: lengthRule.unit } as const : null;
    const diagramEntries = selection.entriesFor([id]).filter((entry) => entry.id.startsWith("piece:")).map((e) => e.id).sort();
    return {
      id, status: !quantity ? "no_native_quantity" as const : !diagramEntries.length ? "not_drawn" as const : "identified_in_diagram" as const,
      pipeVersion: pipe.version, levelVersion: level.version, nativeGeometry, geometryDigest: digest(nativeGeometry),
      quantity, diagramEntryCount: diagramEntries.length, diagramEntries: diagramEntries.slice(0, 3), diagramDigest: digest(diagramEntries),
    };
  });

  // Preserve the difference between unchanged geometry and a new engineering
  // calculation input; neither digest is a capacity or stock determination.
  const systemBasis = { design: system.design ?? null, declaredFlowById: items.map((item) => {
    const el = model.elements[item.id];
    return el?.kind === "run_segment" && el.systemId === system.id ? [item.id, el.flow] : [item.id, null];
  }) };
  return {
    status: items.every((item) => item.status === "identified_in_diagram") ? "selected_handoff" as const : "partial" as const,
    modelId: model.modelId, revision: model.revision,
    system: { id: system.id, version: system.version, engineeringBasisDigest: digest(systemBasis) },
    diagram: { id: view.id, version: view.version, kind: drawing.kind },
    scope: "named_native_segments_only" as const, items, notEvaluated: NOT_EVALUATED,
  };
}

/** A read of selected saved records; geometry, quantity and the actual diagram selection are separate fields. */
export function reviewPipeSystemHandoff(ctx: ScriptContext, spec: PipeSystemHandoffSpec) {
  const unavailable = (reason: string) => ({ status: "unavailable" as const, reason });
  // Diagram layout can walk geometry, fixtures, cross-system feeds, levels,
  // phases and load records. Don't call a partial graph equivalent.
  if (!sliceOf(ctx)?.complete) return unavailable("Load a complete saved model before reviewing the native diagram alongside the pipe geometry.");
  return onWorkingWithTouched(ctx, "routes.reviewPipeSystemHandoff", (model, touched) => touched.length ?
    unavailable("Save or discard the working edits before reviewing the selected handoff.") : selectedPipeHandoff(model, spec));
}
