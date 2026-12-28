// SPDX-License-Identifier: Apache-2.0
import type { Command } from "../commands";
import { levelOf } from "../fields/providers/spatial";
import { hostLineOf, OPENING_SILL_KEY } from "../hosting/rows";
import type { ModelState } from "../types";
import { isCalibrated } from "./space-geometry";
import { resolveUnderlayFrame, underlayPointToModel3d } from "./underlay-plane";

/** Values an opening placed from a drawing line keeps, so a person can find the line it came from. */
export const CAD_OPENING_UNDERLAY_KEY = "coordination.cad_opening_underlay";
export const CAD_OPENING_LAYER_KEY = "coordination.cad_opening_layer";
export const CAD_OPENING_LINE_KEY = "coordination.cad_opening_line";

/** One line of a linked CAD drawing, by its two ends in drawing units, to place as an unfilled opening in a wall. */
export interface UnderlayOpeningSpec {
  readonly underlayId: string;
  readonly line: { readonly from: { readonly x: number; readonly y: number }; readonly to: { readonly x: number; readonly y: number } };
  readonly wallId: string;
  /** Layers named as opening layers. The line must be on one; a layer name alone never makes an opening. */
  readonly openingLayers: readonly string[];
  readonly heightMm: number;
  readonly sillMm: number;
  /** How far each line end may sit off the wall's line. Default 5 mm. */
  readonly toleranceMm?: number;
  readonly mark?: string;
}

export type UnderlayOpeningPlan =
  | { readonly ok: true; readonly command: Extract<Command, { type: "create_hosted" }>; readonly layer: string; readonly alongMm: number; readonly widthMm: number }
  | { readonly ok: false; readonly reason: string };

const mmText = (value: number) => `${Number(value.toFixed(1))} mm`;
const sameEnd = (ax: number, ay: number, p: { readonly x: number; readonly y: number }) => ax === p.x && ay === p.y;

/**
 * Plan one unfilled wall opening from one stored line of a linked DXF or DWG. A misuse (an unknown drawing or wall,
 * a bad size) throws; a line that does not qualify comes back with the reason and nothing to place.
 *
 * Stored linework keeps no CAD entity handles, so the line is named by its exact ends. A line that shares an end with
 * another line on an opening layer is treated as part of an arc or polyline and refused.
 */
export function planUnderlayOpening(model: ModelState, spec: UnderlayOpeningSpec, openingId: string): UnderlayOpeningPlan {
  const underlay = model.elements[spec.underlayId];
  if (underlay?.kind !== "drawing_underlay") throw new Error(`"${spec.underlayId}" is not a linked drawing this script read. Add "drawing_underlay" to reads.kinds and pass an id from documents.underlays.`);
  if (underlay.source.format !== "dxf" && underlay.source.format !== "dwg") throw new Error(`"${spec.underlayId}" is a ${underlay.source.format.toUpperCase()}, not a CAD drawing. Openings are placed from a linked DXF or DWG line.`);
  if (!underlay.vectors || !isCalibrated(underlay)) throw new Error(`"${spec.underlayId}" has no calibrated stored linework. Set its scale first.`);
  if (underlay.placement && underlay.placement.kind !== "level") throw new Error(`"${spec.underlayId}" is not on a level plan.`);
  const levelId = underlay.placement?.levelId ?? underlay.levelId;
  const wall = model.elements[spec.wallId];
  if (wall?.kind !== "wall") throw new Error(`"${spec.wallId}" is not a wall this script read.`);
  const { heightMm, sillMm } = spec;
  const toleranceMm = spec.toleranceMm ?? 5;
  if (!(heightMm > 0) || !(sillMm >= 0) || !(toleranceMm > 0)) throw new Error("Give a positive height and tolerance and a sill at or above the wall's floor.");
  const named = spec.openingLayers.map((name) => name.trim().toUpperCase()).filter(Boolean);
  if (!named.length) throw new Error("Name at least one opening layer, such as \"A-OPENING\".");
  const { from, to } = spec.line;
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) throw new Error("Give both line ends as finite drawing coordinates.");

  const layers = underlay.vectors.layers;
  const layerName = (index: number) => layers[index]?.name ?? "0";
  const isOpeningLayer = (index: number) => named.includes(layerName(index).toUpperCase());
  const matches = underlay.vectors.segments.filter(([ax, ay, bx, by]) =>
    (sameEnd(ax, ay, from) && sameEnd(bx, by, to)) || (sameEnd(ax, ay, to) && sameEnd(bx, by, from)));
  if (!matches.length) return { ok: false, reason: "The drawing has no stored line with those two ends. Copy the ends exactly from the drawing." };
  const chosen = matches.find(([, , , , layer]) => isOpeningLayer(layer));
  if (!chosen) return { ok: false, reason: `The line is on layer ${layerName(matches[0]?.[4] ?? 0)}, which is not one of the named opening layers.` };
  // A stored arc or polyline is a chain of lines; only a lone straight line places an opening.
  const joined = underlay.vectors.segments.some((segment) => segment !== chosen && isOpeningLayer(segment[4])
    && [from, to].some((end) => sameEnd(segment[0], segment[1], end) || sameEnd(segment[2], segment[3], end)));
  if (joined) return { ok: false, reason: "The line continues into another line on an opening layer, as an arc or polyline does. Only a single straight line places an opening." };

  if (levelOf(model.elements, wall)?.id !== levelId) return { ok: false, reason: `Wall ${wall.id} is not on the drawing's level.` };
  const frame = resolveUnderlayFrame(model.elements, underlay);
  const line = hostLineOf(wall, model.elements);
  if (!frame || !line) return { ok: false, reason: "The drawing's saved placement or the wall's line is not available." };
  const dx = line.end.x - line.start.x, dy = line.end.y - line.start.y, length = Math.hypot(dx, dy);
  if (!(length > 0)) throw new Error(`Wall ${wall.id} has no length.`);
  const ux = dx / length, uy = dy / length;
  const stations: number[] = [];
  for (const end of [from, to].map((p) => underlayPointToModel3d(frame, underlay.calibration, p))) {
    const rx = end.x - line.start.x, ry = end.y - line.start.y;
    const off = Math.abs(rx * -uy + ry * ux), s = rx * ux + ry * uy;
    if (off > toleranceMm) return { ok: false, reason: `A line end is ${mmText(off)} off the line of wall ${wall.id}, more than ${mmText(toleranceMm)}.` };
    if (s < -toleranceMm || s > length + toleranceMm) return { ok: false, reason: `A line end is past the end of wall ${wall.id}.` };
    stations.push(Math.min(length, Math.max(0, s)));
  }
  const [s0 = 0, s1 = 0] = stations;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const widthMm = round(Math.abs(s1 - s0)), alongMm = round((s0 + s1) / 2);
  if (!(widthMm > 0)) return { ok: false, reason: "The line runs across the wall, not along it, so it gives no opening width." };
  if (sillMm + heightMm > wall.height + 1e-6) return { ok: false, reason: `The opening's head at ${mmText(sillMm + heightMm)} would be above wall ${wall.id} (${mmText(wall.height)}).` };
  const layer = layerName(chosen[4]);
  return { ok: true, layer, alongMm, widthMm, command: {
    type: "create_hosted", elementId: openingId, kind: "opening", openingType: "opening", hostId: wall.id, s: alongMm, side: 1,
    size: { widthMm, heightMm }, ...(spec.mark ? { mark: spec.mark } : {}),
    values: {
      [OPENING_SILL_KEY]: sillMm,
      [CAD_OPENING_UNDERLAY_KEY]: underlay.id,
      [CAD_OPENING_LAYER_KEY]: layer,
      [CAD_OPENING_LINE_KEY]: `${chosen[0]},${chosen[1]} ${chosen[2]},${chosen[3]}`,
    },
  } };
}
