/** The door field this add-on owns: the id of a hardware-set record, typed on each door. */
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { SECURE_SIDES } from "./devices";
import { LOCK_FUNCTIONS } from "./lock-function";
import { GLAZING_TYPE_KEY, TEMPERATURE_RISE_KEY, EXIT_ENCLOSURE_KEY, HARDWARE_SET_KEY, LIBRARY_KEYS, LIBRARY_PARAMETER_SET_ID, LITE_AREA_KEY, LOCK_FUNCTION_KEY, PARAMETER_SET_ID, SECURE_SIDE_KEY } from "./ids";

export const OPENINGS_PARAMETER_SET: PackParameterSet = {
  id: PARAMETER_SET_ID,
  label: "Door hardware (Openings)",
  parameters: [
    {
      key: HARDWARE_SET_KEY,
      label: "Hardware set (Openings)",
      classes: ["arch.door"],
      valueType: "text",
      maxLength: 40,
      group: "Openings",
      description: "The id of a hardware-set record saved in this model. Separate from the library's free-text Hardware set field.",
    },
    {
      // Idea 326.
      key: LITE_AREA_KEY,
      label: "Vision lite area (Openings)",
      classes: ["arch.door"],
      valueType: "quantity",
      kind: "area",
      unit: "m2",
      group: "Openings",
      description: "The glazed area of the door's vision lites, all leaves together, as the designer supplies it. Blank is not known, never no lite: write 0 for a door with none. Checked against the rating table's max_lite_area column.",
    },
    {
      key: GLAZING_TYPE_KEY, label: "Glazing type (Openings)", classes: ["arch.door"],
      valueType: "text", maxLength: 80, group: "Openings",
      description: "Project glazing designation for a door with a vision lite. Match the rating table text exactly.",
    },
    {
      key: TEMPERATURE_RISE_KEY, label: "Temperature rise (Openings)", classes: ["arch.door"],
      valueType: "quantity", kind: "temperature_delta", unit: "K", group: "Openings",
      description: "Door temperature-rise rating on the test basis used by the project table. Supply a difference in kelvins.",
    },
    {
      key: EXIT_ENCLOSURE_KEY, label: "Exit enclosure (Openings)", classes: ["arch.door"],
      valueType: "choice", choices: ["YES", "NO"], group: "Openings",
      description: "Does this door serve an exit enclosure? Blank leaves enclosure-specific comparisons unchecked.",
    },
    {
      // Idea 354.
      key: LOCK_FUNCTION_KEY,
      label: "Lock function (Openings)",
      classes: ["arch.door"],
      valueType: "choice",
      choices: [...LOCK_FUNCTIONS],
      group: "Openings",
      description: "What the lock does, as the owner and designer chose it. Compared with the lock-function table saved in this model, for the room uses on each side; a difference is asked about, never failed. Blank: not chosen yet.",
    },
    {
      // Idea 367.
      key: SECURE_SIDE_KEY,
      label: "Secure side (Openings)",
      classes: ["arch.door"],
      valueType: "choice",
      choices: [...SECURE_SIDES],
      group: "Openings",
      description: "Which face of the wall is the secure side, in the same terms as the door's swing (INWARD or OUTWARD). The door-devices read puts the card reader on the other face and the request-to-exit device on this one. Blank: not decided, so neither is placed.",
    },
  ],
};

const TRI_CHOICES = ["YES", "NO", "UNKNOWN"];
const code = (key: string, label: string, what: string) => ({ key, label, classes: ["arch.door"], valueType: "text" as const, maxLength: 40, group: "Openings library", description: `The code of a ${what} in the Openings library (README, "The opening library").` });
const need = (key: string, label: string, what: string) => ({ key, label, classes: ["arch.door"], valueType: "choice" as const, choices: TRI_CHOICES, group: "Openings library", description: `Whether this opening needs ${what}: Yes, No or Unknown. Left blank, it is unknown, never a no.` });

/** Batch 15: the opening library's door fields. A door that fills any of them is checked against the library. */
export const LIBRARY_PARAMETER_SET: PackParameterSet = {
  id: LIBRARY_PARAMETER_SET_ID,
  label: "Opening library (Openings)",
  parameters: [
    code(LIBRARY_KEYS.doorType, "Door type (Openings library)", "door type"),
    code(LIBRARY_KEYS.frameType, "Frame type (Openings library)", "frame type"),
    code(LIBRARY_KEYS.hardwareSet, "Library hardware set (Openings library)", "hardware set (not a hardware-set record saved in the model)"),
    code(LIBRARY_KEYS.securityType, "Security type (Openings library)", "security type"),
    code(LIBRARY_KEYS.weatheringSet, "Weathering set (Openings library)", "weathering set"),
    code(LIBRARY_KEYS.finishSet, "Finish set (Openings library)", "finish set"),
    need(LIBRARY_KEYS.fire, "Needs fire rating (Openings library)", "a fire rating"),
    { key: LIBRARY_KEYS.fireRating, label: "Fire rating needed (Openings library)", classes: ["arch.door"], valueType: "text", maxLength: 40, group: "Openings library", description: "The fire rating this opening needs, as text (for example 60 min), when it needs one." },
    need(LIBRARY_KEYS.egress, "Needs egress (Openings library)", "egress"),
    need(LIBRARY_KEYS.accessible, "Needs accessibility (Openings library)", "accessibility"),
    need(LIBRARY_KEYS.electrified, "Needs electrification (Openings library)", "electrification"),
    need(LIBRARY_KEYS.securityDevices, "Needs security devices (Openings library)", "security devices"),
    need(LIBRARY_KEYS.weathering, "Needs weathering (Openings library)", "weathering"),
  ],
};
