// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import { asElementId, type ModelState } from "../types";
import {
  coordinationElementInput, coordinationPortInput, trackCoordinationItem,
  type CoordinationElementRef, type CoordinationInput, type CoordinationRegisterItem,
} from "./coordination-register";

type DrawingInput = Extract<CoordinationInput, { kind: "drawing" }>;

/** Unapproved data. All quantities are declared by the requester, never selected by a sizing rule. */
export interface PenetrationRequestSpec {
  readonly id: string;
  readonly mark: string;
  readonly title: string;
  readonly discipline: string;
  readonly ownerId: string;
  readonly lineageId: string;
  readonly levelId: string;
  readonly hostId: string;
  readonly equipmentId: string;
  readonly inlet: { readonly elementId: string; readonly portId: string };
  readonly at: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  readonly size: { readonly kind: "rectangle"; readonly width: Measure; readonly height: Measure } |
    { readonly kind: "circle"; readonly diameter: Measure };
  readonly tolerance: Measure;
  readonly sleeveOwnerId: string;
  readonly firestopOwnerId: string;
  readonly requestedBy: string;
  readonly requestedAt: string;
  readonly reason: string;
  readonly drawingInputs?: readonly DrawingInput[];
}

const mm = (value: Measure): number => measureIn(value, "mm");

/** Build the normal openings-register basis from actual working model inputs; does not save or approve it. */
export function draftPenetrationRequest(model: ModelState, spec: PenetrationRequestSpec): CoordinationRegisterItem {
  if (model.elements[spec.levelId]?.kind !== "level") throw new Error("Choose a model level for the penetration position and inlet.");
  const hostRow = model.elements[spec.hostId];
  if (!hostRow || !(hostRow.kind === "wall" || hostRow.kind === "slab" || hostRow.kind === "beam" || hostRow.kind === "roof")) {
    throw new Error("Choose the wall, slab, beam or roof that hosts the penetration.");
  }
  if (model.elements[spec.equipmentId]?.kind !== "part") throw new Error("Choose a placed part as the related equipment.");
  const hostPin = coordinationElementInput(model, spec.lineageId, asElementId(spec.hostId));
  const equipmentPin = coordinationElementInput(model, spec.lineageId, asElementId(spec.equipmentId));
  const inletPin = coordinationPortInput(model, spec.lineageId, asElementId(spec.inlet.elementId), { id: spec.inlet.portId, levelId: spec.levelId });
  if (!hostPin || !equipmentPin || !inletPin?.port) throw new Error("The requested host, equipment and named inlet must all still exist in the model.");
  const elementRef = ({modelId, lineageId, elementId}: CoordinationElementRef): CoordinationElementRef => ({ modelId, lineageId, elementId });
  const { x, y, z } = spec.at;
  return trackCoordinationItem({
    id: spec.id, title: spec.title, kind: "opening", discipline: spec.discipline, ownerId: spec.ownerId,
    location: { modelId: model.modelId, levelId: spec.levelId, atMm: { x: mm(x), y: mm(y), z: mm(z) } },
    inputs: [hostPin, equipmentPin, inletPin, ...(spec.drawingInputs ?? [])],
    opening: {
      mark: spec.mark, host: elementRef(hostPin),
      profile: spec.size.kind === "circle" ? { kind: "circle", diameterMm: mm(spec.size.diameter) } : {
        kind: "rectangle", widthMm: mm(spec.size.width), heightMm: mm(spec.size.height),
      },
      interfaceRequest: {
        equipment: elementRef(equipmentPin), inlet: { ...elementRef(inletPin), port: { id: inletPin.port.id, levelId: inletPin.port.levelId } },
        tolerance: spec.tolerance, sleeveOwnerId: spec.sleeveOwnerId, firestopOwnerId: spec.firestopOwnerId,
        requestedBy: spec.requestedBy, requestedAt: spec.requestedAt, reason: spec.reason,
      },
    },
  });
}
