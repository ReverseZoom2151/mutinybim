import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { doorHanding, doorOf, doorOperation, doorSwing } from "bim-pack-openings";
import { z } from "zod";
import { canonicalFromExploration, replayTrace } from "./canonical-graph";
import { checkDoor } from "./check-door";
import { explore } from "./explore";
import { RULE_IDS } from "./ids";
import { OPENING_MODELS } from "./models";
import { isFireReentry, modelSubject } from "./rules/finding";
import { stepWords } from "./words";

const request = z.strictObject({
  elementId: z.string().min(1),
  rule: z.enum([RULE_IDS.egressModel, RULE_IDS.fireReentry]).default(RULE_IDS.egressModel),
  subject: z.string().optional(),
});

/** Build only on demand. A client cannot supply frames, graph edges or model constants. */
export const FINDING_REPLAY: PackReadDef = {
  id: "door_detailer.finding_replay",
  label: "Replay a door finding's shortest counterexample on its 3D leaf with contacts and timers. Pass { elementId, rule?, subject? }.",
  run(model, input, scope) {
    const parsed = request.safeParse(input);
    if (!parsed.success) return { refused: "Specify a door elementId and its egress or re-entry rule." };
    if (!scope?.holdsAll?.("service_catalog") || !scope.holdsAll("element_type")) {
      return { refused: "Include service_catalog and element_type in reads.kinds to resolve the door." };
    }
    const { elementId, rule, subject } = parsed.data;
    const el = model.elements[elementId];
    const door = el && doorOf(el);
    if (!door) return { refused: "Door missing or outside this read. Include opening in reads.kinds." };
    const check = checkDoor(model.elements, door);
    if (check.s !== "checked") return { refused: check.s === "not_checked" ? check.reason : "This door has no readable detailing." };
    const { verdict, setId } = check;
    const own = verdict.violations.filter((v) => isFireReentry(v) === (rule === RULE_IDS.fireReentry));
    const first = own[0];
    if (!first || (subject !== undefined && subject !== modelSubject(setId, verdict, own))) {
      return { refused: "This finding no longer matches the door. Refresh the checks." };
    }
    const machine = OPENING_MODELS[verdict.opening];
    const { graph } = canonicalFromExploration(explore(machine.spec(verdict.constants), { maxStates: machine.maxStates }));
    const frames = replayTrace(graph, first.trace).map(({ index, action, state }) => ({
      index, action, state, label: action === null ? "Initial state" : stepWords(action, verdict.opening),
      open: typeof state.doorOpen === "boolean" ? state.doorOpen : !state.doorClosed,
    }));
    const { op } = doorOperation(model.elements, door);
    const swing = doorSwing(model.elements, door);
    return {
      mark: door.mark || door.id, property: first.property, setId, opening: verdict.opening, frames,
      width: door.width, height: door.height,
      nativeSwing: (op === null || op === "SINGLE_SWING_LEFT" || op === "SINGLE_SWING_RIGHT") && swing.s === "one_way",
      right: op === null ? (doorHanding(model.elements, door) ?? "").startsWith("R") : op.endsWith("RIGHT"),
      outward: swing.s === "one_way" && swing.side === "OUTWARD",
    };
  },
};
