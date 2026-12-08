import { measure, measureIn, type Measure } from "@permitzip/bim-units";

/** Within this many mm² two areas count as equal (float sums of rectangles). */
const AREA_TOLERANCE_MM2 = 1;
const area = (mm2: number): Measure => measure("area", mm2, "mm2");

/** Target areas for named rooms or spaces on one floor, plus area held back on purpose. */
export interface FloorAreaBudgetInput {
  /** One target per named room or space. Areas in any area unit. */
  readonly targets: readonly { readonly roomId: string; readonly area: Measure }[];
  /** Area kept free on purpose (future growth, uncertainty). Counts against the floor. */
  readonly reserve?: Measure;
}

export interface FloorAreaBudgetRoom {
  readonly roomId: string;
  readonly target?: Measure;
  /** The room's own modelled area on this floor. Overlapping rooms each count the shared part. */
  readonly modelled?: Measure;
  /** Modelled minus target, when both are known. */
  readonly difference?: Measure;
}

/**
 * The floor's area set against a stated programme. `over_allocated`: the
 * targets and reserve need more than the floor has, whatever else is added.
 * `underdetermined`: a checked room has no target, or a target names a room
 * that was not checked on this floor, so the balance is not known yet.
 */
export interface FloorAreaBudget {
  readonly status: "within" | "over_allocated" | "underdetermined";
  readonly floorArea: Measure;
  readonly targetArea: Measure;
  readonly reserve: Measure;
  /** Floor minus targets minus reserve: what is left for circulation, walls and anything not in the programme. Negative when over-allocated. */
  readonly unprogrammedArea: Measure;
  /** Union of the checked rooms on the floor, from the saved outlines. */
  readonly modelledRoomArea: Measure;
  /** Floor not inside any checked room. */
  readonly unclaimedArea: Measure;
  readonly rooms: readonly FloorAreaBudgetRoom[];
  readonly roomsWithoutTarget: readonly string[];
  readonly targetsWithoutRoom: readonly string[];
  readonly reasons: readonly string[];
}

/** Areas are mm². `roomAreasMm2` holds each checked room's own area on the floor. */
export function floorAreaBudget(
  input: FloorAreaBudgetInput,
  floorMm2: number,
  coveredMm2: number,
  roomAreasMm2: ReadonlyMap<string, number>,
): FloorAreaBudget {
  const targets = new Map(input.targets.map((t) => [t.roomId, measureIn(t.area, "mm2")]));
  const targetMm2 = [...targets.values()].reduce((sum, mm2) => sum + mm2, 0);
  const reserveMm2 = input.reserve ? measureIn(input.reserve, "mm2") : 0;
  const unprogrammedMm2 = floorMm2 - targetMm2 - reserveMm2;
  const ids = [...new Set([...roomAreasMm2.keys(), ...targets.keys()])].sort();
  const rooms = ids.map((roomId): FloorAreaBudgetRoom => {
    const target = targets.get(roomId), modelled = roomAreasMm2.get(roomId);
    return {
      roomId,
      ...(target !== undefined ? { target: area(target) } : {}),
      ...(modelled !== undefined ? { modelled: area(modelled) } : {}),
      ...(target !== undefined && modelled !== undefined ? { difference: area(modelled - target) } : {}),
    };
  });
  const roomsWithoutTarget = ids.filter((id) => roomAreasMm2.has(id) && !targets.has(id));
  const targetsWithoutRoom = ids.filter((id) => targets.has(id) && !roomAreasMm2.has(id));
  const reasons: string[] = [];
  let status: FloorAreaBudget["status"] = "within";
  if (unprogrammedMm2 < -AREA_TOLERANCE_MM2) {
    status = "over_allocated";
    reasons.push("The targets and reserve need more area than the floor has. Lower a target or the reserve, or use a larger floor.");
  } else if (roomsWithoutTarget.length || targetsWithoutRoom.length) {
    status = "underdetermined";
    if (roomsWithoutTarget.length) reasons.push(`Give a target to ${roomsWithoutTarget.join(", ")}, or leave it out of the rooms checked.`);
    if (targetsWithoutRoom.length) reasons.push(`No checked room on this floor for the target of ${targetsWithoutRoom.join(", ")}. Add the room to the rooms checked, or check its own floor.`);
  }
  return {
    status,
    floorArea: area(floorMm2),
    targetArea: area(targetMm2),
    reserve: area(reserveMm2),
    unprogrammedArea: area(unprogrammedMm2),
    modelledRoomArea: area(coveredMm2),
    unclaimedArea: area(floorMm2 - coveredMm2),
    rooms,
    roomsWithoutTarget,
    targetsWithoutRoom,
    reasons,
  };
}
