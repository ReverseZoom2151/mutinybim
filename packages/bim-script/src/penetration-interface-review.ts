// SPDX-License-Identifier: Apache-2.0
import { asElementId, heightFrameOf, portInfoIn, type InputRef, type ModelState, type Opening } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";

/** Provisional wall-opening coordination facts, not a proposed cut or design calculation. */
export interface OpeningInterfaceRequest {
  readonly equipmentId: string;
  readonly inlet: { readonly elementId: string; readonly port: string };
  readonly center: { readonly x: Measure; readonly y: Measure };
  readonly width: Measure;
  readonly height: Measure;
  readonly tolerance: Measure;
  readonly sleeveOwner: string;
  readonly firestopOwner: string;
}

export interface OpeningInterfaceBasis {
  readonly equipmentId: string;
  readonly inlet: { readonly elementId: string; readonly port: string };
  readonly centerMm: { readonly x: number; readonly y: number };
  readonly widthMm: number;
  readonly heightMm: number;
  readonly toleranceMm: number;
  readonly sleeveOwner: string;
  readonly firestopOwner: string;
}

const prefix = "coordination.penetration.";
const key = (name: string) => `${prefix}${name}`;
const owner = (value: string) => value.trim().length > 0 && value.trim().length <= 120 && !/\p{C}/u.test(value);
const distance = (n: number) => Number.isFinite(n) && Math.abs(n) <= 100_000_000;
const removed = (el: object) => "deleted" in el && el.deleted === true;

function nativeDependencies(model: ModelState, basis: OpeningInterfaceBasis, levelId: string): readonly string[] | null {
  const { elements } = model;
  const equipment = elements[basis.equipmentId], inletRecord = elements[basis.inlet.elementId];
  if (equipment?.kind !== "part" || removed(equipment) || !inletRecord || removed(inletRecord)) return null;
  const ids = new Set([equipment.id, inletRecord.id, equipment.levelId, equipment.typeId]);
  if (elements[equipment.levelId]?.kind !== "level" || elements[equipment.typeId]?.kind !== "part_type") return null;
  const inletLevel = heightFrameOf(inletRecord);
  if (!inletLevel || elements[inletLevel]?.kind !== "level") return null;
  ids.add(inletLevel);
  if (inletRecord.kind === "part") ids.add(inletRecord.typeId);
  const info = portInfoIn(elements, { elementId: asElementId(basis.inlet.elementId), port: basis.inlet.port }, levelId);
  if (!info || ![info.position.x, info.position.y, info.position.z].every(Number.isFinite)) return null;
  return [...ids];
}

export function insideRequestedPlan(opening: Opening, basis: OpeningInterfaceBasis): boolean {
  return Math.hypot(opening.position.x - basis.centerMm.x, opening.position.y - basis.centerMm.y) <= basis.toleranceMm &&
    Math.abs(opening.width - basis.widthMm) <= basis.toleranceMm && Math.abs(opening.height - basis.heightMm) <= basis.toleranceMm;
}

export function stageInterfaceBasis(model: ModelState, opening: Opening, levelId: string, request: OpeningInterfaceRequest, accepted: boolean) {
  const { equipmentId, inlet } = request;
  const mm = (value: Measure) => measureIn(value, "mm");
  const basis: OpeningInterfaceBasis = { equipmentId, inlet,
    centerMm: { x: mm(request.center.x), y: mm(request.center.y) }, widthMm: mm(request.width), heightMm: mm(request.height),
    toleranceMm: mm(request.tolerance), sleeveOwner: request.sleeveOwner.trim(), firestopOwner: request.firestopOwner.trim() };
  if (!validRequest(basis)) throw new Error("Name both interface owners and provide finite opening dimensions, position and a nonnegative tolerance.");
  const dependencies = nativeDependencies(model, basis, levelId);
  if (!dependencies) throw new Error("Read the placed equipment and the exact named live inlet, including their levels and part types.");
  if (accepted && !insideRequestedPlan(opening, basis)) throw new Error("The saved opening falls outside the declared plan position or size tolerance. Keep the interface proposed until it is reviewed.");
  const inputs: InputRef[] = [
    { key: key("equipment"), elementId: equipmentId }, { key: key("inlet"), elementId: inlet.elementId, value: inlet.port },
    { key: key("x"), value: basis.centerMm.x, unit: "mm" }, { key: key("y"), value: basis.centerMm.y, unit: "mm" },
    { key: key("width"), value: basis.widthMm, unit: "mm" }, { key: key("height"), value: basis.heightMm, unit: "mm" },
    { key: key("tolerance"), value: basis.toleranceMm, unit: "mm" },
    { key: key("sleeve_owner"), value: basis.sleeveOwner }, { key: key("firestop_owner"), value: basis.firestopOwner },
  ];
  return { inputs, dependencies };
}

function validRequest(basis: OpeningInterfaceBasis): boolean {
  return [basis.centerMm.x, basis.centerMm.y, basis.widthMm, basis.heightMm, basis.toleranceMm].every(distance) &&
    basis.widthMm > 0 && basis.heightMm > 0 && basis.toleranceMm >= 0 &&
    basis.inlet.port.trim() === basis.inlet.port && basis.inlet.port.length > 0 && basis.inlet.port.length <= 120 &&
    owner(basis.sleeveOwner) && owner(basis.firestopOwner);
}

/** Null means malformed interface evidence, undefined means an older ordinary opening review. */
export function readInterfaceBasis(inputs: readonly InputRef[]): OpeningInterfaceBasis | null | undefined {
  const fields = inputs.filter(({ key }) => key.startsWith(prefix));
  if (!fields.length) return undefined;
  const map = new Map(fields.map((row) => [row.key, row]));
  if (fields.length !== 9 || map.size !== 9) return null;
  const equipmentId = map.get(key("equipment"))?.elementId;
  const inlet = map.get(key("inlet"));
  const n = (name: string) => {
    const ref = map.get(key(name));
    return ref?.unit === "mm" && typeof ref.value === "number" ? ref.value : NaN;
  };
  const sleeveOwner = map.get(key("sleeve_owner"))?.value, firestopOwner = map.get(key("firestop_owner"))?.value;
  if (!equipmentId || !inlet?.elementId || typeof inlet.value !== "string" || typeof sleeveOwner !== "string" || typeof firestopOwner !== "string") return null;
  const basis: OpeningInterfaceBasis = { equipmentId, inlet: { elementId: inlet.elementId, port: inlet.value },
    centerMm: { x: n("x"), y: n("y") }, widthMm: n("width"), heightMm: n("height"), toleranceMm: n("tolerance"), sleeveOwner, firestopOwner };
  return validRequest(basis) ? basis : null;
}

export function supportedInterfaceBasis(model: ModelState, basis: OpeningInterfaceBasis, levelId: string, pinned: ReadonlySet<string>): boolean {
  return nativeDependencies(model, basis, levelId)?.every((id) => pinned.has(id)) === true;
}
