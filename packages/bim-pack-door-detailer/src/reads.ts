/**
 * The add-on's script and host reads. Counterexamples and the commands that add its Showcase doors (`showcase_commands`),
      };
    },
  },
  {
 * The add-on's script and host reads. Precomputed verdict coverage and the commands that add its Showcase doors (`showcase_commands`),
 * which a Showcase host runs when the add-on is opted in. Reads never edit the model; they return data or a refusal.
 */
import type { PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { checkDoor, precomputed } from "./check-door";
import { whereText } from "./rules/finding";
import { PACK_ID } from "./ids";
import { doorDetailerShowcaseCommands } from "./showcase";

const SHOWCASE_INPUT = z.strictObject({
  levelId: z.string().trim().min(1, "a non-blank id"),
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const refuse = (refused: string): PackRefusal => ({ refused });

export const DOOR_DETAILER_READS: readonly PackReadDef[] = [
  {
    id: "door_detailer.counterexamples",
    label: "Door detailer counterexamples for { elementId }, with repeated steps counted, hardware set id and DLY-1 delayed egress timing",
    run(model, input, scope) {
      const parsed = z.strictObject({ elementId: z.string().trim().min(1) }).safeParse(input);
      if (!parsed.success) return refuse("Specify a door elementId.");
      if (scope?.holdsAll && (!scope.holdsAll("service_catalog") || !scope.holdsAll("element_type"))) {
        return refuse("Include service_catalog and element_type in reads.kinds to check the door.");
      }
      const el = model.elements[parsed.data.elementId];
      if (!el) return refuse("Door missing or outside this read. Include opening in reads.kinds.");
      const check = checkDoor(model.elements, el);
      if (check.s !== "checked") return check;
      const { opening, violations } = check.verdict;
      return {
        s: check.s, setId: check.setId, opening,
        ...(opening === "DLY-1" ? { timing: {
          egressDelayTicks: check.detailing.egressDelayTicks,
          approvedEgressDelaySeconds: check.detailing.approvedEgressDelaySeconds,
          nuisanceTicks: check.detailing.nuisanceTicks,
          approvedNuisanceTicks: check.detailing.approvedNuisanceTicks,
        } } : {}),
        violations: violations.map((v) => ({ property: v.property, steps: v.trace.length - 1, sequence: whereText(v, opening) })),
      };
    },
  },
  {
    id: "door_detailer.verdict_source",
    label: "Precomputed MAG-1 verdict or runtime check for { elementId }, with explored state counts and broken properties",
    run(model, input, scope) {
      const parsed = z.strictObject({ elementId: z.string().min(1) }).safeParse(input);
      if (!parsed.success) return refuse("Specify a door elementId.");
      if (!scope?.holdsAll?.("service_catalog") || !scope.holdsAll("element_type")) return refuse("Include service_catalog and element_type in reads.kinds.");
      const el = model.elements[parsed.data.elementId];
      if (!el) return refuse("No door in scope. Include opening in reads.kinds.");
      const result = checkDoor(model.elements, el);
      if (result.s !== "checked") return result;
      const { verdict } = result;
      return {
        s: result.s, setId: result.setId, opening: verdict.opening,
        source: precomputed(verdict) ? "precomputed" : "runtime",
        states: verdict.distinct, violations: verdict.violations.map((v) => v.property),
      };
    },
  },
  {
    id: `${PACK_ID}.showcase_commands`,
    label: "Door detailer: the commands that add its Showcase doors on a level",
    run(model, input) {
      const r = SHOWCASE_INPUT.safeParse(input);
      if (!r.success) return refuse(`${PACK_ID}.showcase_commands input: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`);
      const lvl = model.elements[r.data.levelId];
      // A read sees only what its reads bring, so an absent level may just be outside them.
      if (!lvl) return refuse(`No level ${r.data.levelId} in what this read can see (missing, or outside the script's reads: set reads.levels).`);
      if (lvl.kind !== "level") return refuse(`${r.data.levelId} is a ${lvl.kind}, not a level.`);
      return { commands: doorDetailerShowcaseCommands(r.data) };
    },
  },
];
