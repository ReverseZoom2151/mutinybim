// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { Component, ModelState, PartInstance } from "./types";

export const COMPONENT_SUPPORT_FEATURE = "elements:component_support";
export const componentSupportSchema = z.object({
  elementId: z.string().min(1).max(200),
  /** Distance from the support's top down to the supported base, in mm. */
  embedMm: z.number().finite().min(0).max(100_000).optional(),
}).strict();
export type ComponentSupport = z.infer<typeof componentSupportSchema>;

/** For a footing, the placement denotes its top. Other explicit bodies rise from the placement. */
export function componentBaseOffsetMm(component: Component): number {
  const offset = component.placement?.kind === "point" ? component.placement.offsetMm : 0;
  return offset - (component.category === "footing" ? component.heightMm ?? 0 : 0);
}

function base(model: ModelState, el: Component): number | null {
  if (el.placement?.kind !== "point" || !el.heightMm) return null;
  const level = model.elements[el.placement.levelId];
  return level?.kind === "level" ? level.elevationMm + componentBaseOffsetMm(el) : null;
}

export function supportTopMm(model: ModelState, link: ComponentSupport): number | null {
  const host = model.elements[link.elementId];
  if (host?.kind !== "component" || !host.heightMm) return null;
  const bottom = base(model, host);
  return bottom === null ? null : bottom + host.heightMm;
}

export interface ComponentSupportState {
  readonly supportId: string;
  readonly status: "seated" | "missing" | "outside" | "too_deep" | "above" | "below";
  readonly topMm: number | null;
  readonly gapMm: number | null;
  readonly embedMm: number;
}

/** Recheck both ends on demand. A component needs its full oriented footprint
 * supported. A part uses its insertion point, matching the part host contract. */
export function componentSupportState(model: ModelState, el: Component | PartInstance): ComponentSupportState | null {
  const link = el.kind === "component" ? el.support : el.host?.kind === "component" ? el.host : undefined;
  if (!link) return null;
  const supportId = link.elementId;
  const embedMm = link.embedMm ?? 0;
  const topMm = supportTopMm(model, link);
  const host = model.elements[supportId];
  const level = el.kind === "part" ? model.elements[el.levelId] : undefined;
  const bottom = el.kind === "component" ? base(model, el) : level?.kind === "level" ? level.elevationMm + el.offsetMm : null;
  const curb = el.kind === "part" ? el.curbMm ?? 0 : 0;
  if (host?.kind !== "component" || !host.heightMm || topMm === null || bottom === null) {
    return { supportId, status: "missing", topMm, gapMm: null, embedMm };
  }
  const gapMm = bottom - (topMm - embedMm + curb);
  const state = { supportId, topMm, gapMm, embedMm };
  if (embedMm > host.heightMm || (el.kind === "component" && embedMm > (el.heightMm ?? 0))) return { ...state, status: "too_deep" };
  const theta = host.rotationDeg * Math.PI / 180;
  const dx = el.position.x - host.position.x;
  const dy = el.position.y - host.position.y;
  const x = Math.abs(dx * Math.cos(theta) + dy * Math.sin(theta));
  const y = Math.abs(dy * Math.cos(theta) - dx * Math.sin(theta));
  const delta = el.rotationDeg * Math.PI / 180 - theta;
  const cos = Math.abs(Math.cos(delta));
  const sin = Math.abs(Math.sin(delta));
  const w = el.kind === "component" ? el.size.x : 0;
  const d = el.kind === "component" ? el.size.y : 0;
  if (2 * x + w * cos + d * sin > host.size.x + 0.001 || 2 * y + w * sin + d * cos > host.size.y + 0.001) return { ...state, status: "outside" };
  return { ...state, status: gapMm > 0.1 ? "above" : gapMm < -0.1 ? "below" : "seated" };
}
