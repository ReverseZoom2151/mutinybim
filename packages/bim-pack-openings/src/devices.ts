/**
 * Idea 367 (first step): access-control devices placed by rule from a door's handing and secure side. The door field
 * "Secure side (Openings)" says which face of the wall is secure, in the same terms as the door's swing (INWARD is the
 * face an inward-swinging door opens toward, the wall's left normal; OUTWARD the other). The rule:
 * - the latch jamb is the jamb opposite the hinge, from the door's operation or handing, as the plan draws it;
 * - the card reader is on the free face (the face that isn't secure), beside the latch jamb, `alongMm` past it;
 * - the electric strike is in the latch jamb, in the wall's centre line;
 * - the door contact is in the frame head, `alongMm` in from the latch jamb, at the door's head height;
 * - the request-to-exit device (REX) is on the secure face, `alongMm` past the latch jamb.
 *
 * Re-handing the door moves the reader, strike, contact and REX to the other jamb; changing the secure side moves the
 * reader and the REX to the other face. Mounting distances and heights are the caller's (a mounting table the project
 * supplies), never the add-on's: one not given leaves that coordinate null and says so. Nothing is saved: a script
 * that wants the devices in the model places them itself.
 *
 * Placed only on a single leaf that swings one way. A pair, a double-acting door, and a door that slides, folds, rolls
 * or whose operation doesn't read are not placed, and the result says why.
 */
import { elementTypeValue, hostLineOf, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { doorHanding, doorOf, doorOperation, OPERATION_KEY } from "./door-facts";
import { doorSwing } from "./exit";
import { SECURE_SIDE_KEY } from "./ids";

export const SECURE_SIDES = ["INWARD", "OUTWARD"] as const;
export type SecureSide = (typeof SECURE_SIDES)[number];
export const DEVICE_KINDS = ["reader", "strike", "contact", "rex"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** A mounting the caller supplies, in millimetres. `alongMm` runs from the latch jamb away from the opening (the contact's runs into it). */
export interface DeviceMounting {
  readonly alongMm?: number;
  readonly heightMm?: number;
}
export type MountingTable = Partial<Readonly<Record<DeviceKind, DeviceMounting>>>;

export interface PlacedDevice {
  readonly device: DeviceKind;
  /** "free" or "secure" face of the wall, "jamb" (the latch jamb) or "head" (the frame head); null when the secure side isn't known. */
  readonly at: "free" | "secure" | "jamb" | "head" | null;
  /** Plan position in model millimetres; null when it can't be placed (a mounting or the secure side not given). */
  readonly x_mm: number | null;
  readonly y_mm: number | null;
  /** Height above the door's level, mm; null when not given. */
  readonly height_mm: number | null;
  /** Where each value came from, in words. */
  readonly from: { readonly position: string; readonly height: string };
}

export type DoorDevices =
  | { readonly elementId: string; readonly placed: false; readonly why: string }
  | {
      readonly elementId: string;
      readonly placed: true;
      readonly mark: string;
      /** LEFT or RIGHT, as the plan draws the hinge, and where it came from. */
      readonly handing: { readonly hinge: "LEFT" | "RIGHT"; readonly from: string };
      readonly secureSide: { readonly value: SecureSide | null; readonly from: string };
      /** The latch jamb's point on the wall's centre line, model mm. */
      readonly latchJamb: Vec2;
      readonly devices: readonly PlacedDevice[];
      readonly notes: readonly string[];
    };

/** The door's secure side as stored (its own value, else its type's): INWARD, OUTWARD, unset, or a value that doesn't read. */
export function secureSideOf(model: Pick<ModelState, "elements">, doorId: string): { readonly s: "ok"; readonly side: SecureSide } | { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } {
  const el = model.elements[doorId];
  if (!el) return { s: "unset" };
  const v = elementTypeValue(model.elements, el, SECURE_SIDE_KEY);
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  const t = typeof v === "string" ? v.trim().toUpperCase() : "";
  return (SECURE_SIDES as readonly string[]).includes(t) ? { s: "ok", side: t as SecureSide } : { s: "bad", raw: String(v) };
}

const round = (v: number): number => Math.round(v * 10) / 10;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The devices placed on a door by rule; reads only. */
export function doorDevices(model: Pick<ModelState, "elements">, doorId: string, mounting: MountingTable = {}): DoorDevices {
  const elements = model.elements;
  const el = elements[doorId];
  const door = el ? doorOf(el) : null;
  if (!door) return { elementId: doorId, placed: false, why: `${doorId} isn't a door` };
  const host = elements[door.hostId];
  const line = host ? hostLineOf(host, elements) : null;
  if (!line) return { elementId: doorId, placed: false, why: `its host ${door.hostId} isn't a wall this read can see` };
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len === 0 || !(door.width > 0)) return { elementId: doorId, placed: false, why: "its wall has no length or it has no width" };
  const op = doorOperation(elements, door);
  if (op.leaves !== "single") return { elementId: doorId, placed: false, why: op.leaves === "pair" ? "a pair isn't placed in this step" : "its operation doesn't say how many leaves it has" };
  const swing = doorSwing(elements, door);
  if (swing.s !== "one_way") return { elementId: doorId, placed: false, why: "only a single leaf that swings one way is placed in this step" };

  // The hinge as the plan draws it (rules/swing.ts): the operation's side, else the handing's, else left.
  const handing = doorHanding(elements, door);
  const right = op.op !== null ? op.op.endsWith("RIGHT") : (handing ?? "").startsWith("R");
  const handFrom = op.op !== null ? `operation ${op.op} (${OPERATION_KEY})` : handing !== null ? `handing ${handing}` : "no operation or handing stored; the plan draws it left";

  const u = { x: (line.end.x - line.start.x) / len, y: (line.end.y - line.start.y) / len };
  // Side +1 is the wall's left normal, the face an INWARD door opens toward (the Architecture add-on's side).
  const normal = (side: 1 | -1): Vec2 => ({ x: -u.y * side, y: u.x * side });
  const face = line.widthMm / 2;
  // The hinge sits at the +u jamb on a right-hand door, so the latch is at the -u jamb, and the other way round.
  const away = right ? -1 : 1;
  const latch = { x: door.position.x + u.x * away * (door.width / 2), y: door.position.y + u.y * away * (door.width / 2) };

  const ss = secureSideOf(model, doorId);
  const secure: 1 | -1 | null = ss.s === "ok" ? (ss.side === "INWARD" ? 1 : -1) : null;
  const notes: string[] = [];
  if (ss.s === "unset") notes.push("No secure side written, so the reader and the REX aren't placed: set Secure side (Openings).");
  if (ss.s === "bad") notes.push(`Secure side "${ss.raw}" doesn't read as INWARD or OUTWARD, so the reader and the REX aren't placed.`);

  const point = (along: number, side: 1 | -1 | 0): Vec2 => ({ x: round(latch.x + u.x * away * along + normal(side === 0 ? 1 : side).x * (side === 0 ? 0 : face)), y: round(latch.y + u.y * away * along + normal(side === 0 ? 1 : side).y * (side === 0 ? 0 : face)) });
  const given = (m: DeviceMounting | undefined, k: keyof DeviceMounting): number | null => (m && finite(m[k]) ? m[k]! : null);
  const heightOf = (m: DeviceMounting | undefined) => {
    const h = given(m, "heightMm");
    return h === null ? { height_mm: null, height: "not given: supply mounting.heightMm" } : { height_mm: h, height: "supplied" };
  };

  const onFace = (device: "reader" | "rex", side: 1 | -1 | null): PlacedDevice => {
    const m = mounting[device];
    const along = given(m, "alongMm");
    const { height_mm, height } = heightOf(m);
    const at = side === null ? null : device === "reader" ? "free" : "secure";
    const where = device === "reader" ? "free face" : "secure face";
    if (side === null) return { device, at, x_mm: null, y_mm: null, height_mm, from: { position: "not placed: the secure side isn't known", height } };
    if (along === null) return { device, at, x_mm: null, y_mm: null, height_mm, from: { position: `${where} at the latch jamb; distance along not given: supply mounting.alongMm`, height } };
    const p = point(along, side);
    return { device, at, x_mm: p.x, y_mm: p.y, height_mm, from: { position: `rule: ${where}, ${along} mm past the latch jamb (supplied)`, height } };
  };

  const strikeH = heightOf(mounting.strike);
  const contactAlong = given(mounting.contact, "alongMm");
  const sp = point(0, 0);
  const cp = contactAlong === null ? null : point(-contactAlong, 0);
  const devices: PlacedDevice[] = [
    onFace("reader", secure === null ? null : ((-secure) as 1 | -1)),
    { device: "strike", at: "jamb", x_mm: sp.x, y_mm: sp.y, height_mm: strikeH.height_mm, from: { position: "rule: in the latch jamb, on the wall's centre line", height: strikeH.height } },
    {
      device: "contact",
      at: "head",
      x_mm: cp?.x ?? null,
      y_mm: cp?.y ?? null,
      height_mm: door.height > 0 ? door.height : null,
      from: { position: cp ? `rule: in the frame head, ${contactAlong} mm in from the latch jamb (supplied)` : "in the frame head at the latch jamb; distance in not given: supply mounting.alongMm", height: door.height > 0 ? "the door's height (head of the opening)" : "not known: the door has no height" },
    },
    onFace("rex", secure),
  ];
  return {
    elementId: doorId,
    placed: true,
    mark: door.mark.trim(),
    handing: { hinge: right ? "RIGHT" : "LEFT", from: handFrom },
    secureSide: { value: ss.s === "ok" ? ss.side : null, from: ss.s === "ok" ? "Secure side (Openings)" : ss.s === "bad" ? `"${ss.raw}" doesn't read` : "not written" },
    latchJamb: { x: round(latch.x), y: round(latch.y) },
    devices,
    notes,
  };
}
