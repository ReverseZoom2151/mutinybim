/**
 * The add-on's Showcase doors, for a host that loads the add-on by choice. A list of raw commands, run by the host
 * with its own command schema in a pack set holding Openings, this add-on and Architecture. Nothing here runs unless a
 * host asks for it.
 *
 * Nine made-up doors, each with its own Openings hardware set and detailing record. Three STR-1 doors in one wall:
 * - DD-1: the outside plate wired to the controller's exit-request input, so the strike releases without a card or an
 *   inside exit (egress_model: AuthorizedRelease).
 * - DD-2: the same hardware wired as designed: no finding (the near miss).
 * - DD-3: the inside exit switch on the wrong input, so a normal exit raises a forced-door alarm
 *   (egress_model: NoFalseForcedDoorAlarm).
 * And two CLS-1 classroom doors (#333) in a second wall, 3 m further south:
 * - DD-4: an ordinary card still unlocks the door during lockdown (egress_model: LockdownBlocksElectricalEntry).
 * - DD-5: the same door with the card refused in lockdown: no finding (the near miss).
 * DD-6 and DD-7 share the MAG-1 design on a third wall. Only DD-6 fails FireRelease.
 * Every value is made up. Design intent only, never an approval.
 */
import { formatSteps } from "./rules/finding";
import { DETAILING_TYPE } from "./ids";

export interface DetailerShowcaseOptions {
  /** The level the walls and doors go on. The host's own level; the commands don't create one. */
  readonly levelId: string;
  /** The first wall's start point, in millimetres; each following wall is 3 m further south. Default 0, -4000 (clear of the Openings sheet's wall at 0, 0). */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Prefix for every id the commands create. Default "dd". */
  readonly idPrefix?: string;
}

/** The doors, by mark: what each shows. */
export const DETAILER_SHOWCASE_DOORS = {
  "DD-1": "an outside plate on the exit-request input: the strike releases without a card (egress_model)",
  "DD-2": "the same opening wired as designed: no finding",
  "DD-3": "the inside exit switch on the wrong input: a forced-door alarm on a normal exit (egress_model)",
  "DD-4": "a classroom door whose card still unlocks it in lockdown (egress_model)",
  "DD-5": "the same classroom door with the card refused in lockdown: no finding",
  "DD-6": "the MAG-1 door that fails FireRelease (egress_model)",
  "DD-8": "DLY-1, a 30 s setting exceeds the approved 15 s",
  "DD-9": "DLY-1, a 30 s setting matches the approved 30 s",
  "DD-7": "the same MAG-1 door with the design fire relay setting: no finding",
} as const;

/** The commands that add the doors. Every call returns new objects. */
export function doorDetailerShowcaseCommands(options: DetailerShowcaseOptions): readonly Record<string, unknown>[] {
  const { levelId } = options;
  const { x, y } = options.origin ?? { x: 0, y: -4000 };
  const p = options.idPrefix ?? "dd";
  const mark = (n: number) => (p === "dd" ? `DD-${n}` : `DD-${n} [${p}]`);
  const wall = `${p}-wall`;
  const setId = (n: number) => `${p}-hw-${n}`;
  const wiring: Record<number, Record<string, string>> = {
    1: { exitSwitchInput: "exit_request_input", outsidePlate: "exit_request_input" },
    2: { exitSwitchInput: "exit_request_input", outsidePlate: "none" },
    3: { exitSwitchInput: "other_input", outsidePlate: "none" },
  };
  const classroom = { opening: "CLS-1", exitSwitchInput: "other_input", outsidePlate: "none", powerTransfer: "ept", lockdownAfterRestart: "kept" };
  const mag = { opening: "MAG-1", exitSwitchInput: "lock_power", outsidePlate: "none" };
  const delayed = { opening: "DLY-1", exitSwitchInput: "exit_request_input", outsidePlate: "none", egressDelayTicks: 60, nuisanceTicks: 0, approvedNuisanceTicks: 4 };
  const detailing: Record<number, Record<string, string | number>> = {
    8: { ...delayed, approvedEgressDelaySeconds: 15 },
    9: { ...delayed, approvedEgressDelaySeconds: 30 },
    ...Object.fromEntries([1, 2, 3].map((n) => [n, { opening: "STR-1", ...wiring[n] }])),
    4: { ...classroom, cardDuringLockdown: "granted" },
    5: { ...classroom, cardDuringLockdown: "refused" },
    6: { ...mag, fireRelayCuts: "main_supply_only" },
    7: { ...mag, fireRelayCuts: "lock_power" },
  };
  const rows = [
    { id: wall, doors: [1, 2, 3] },
    { id: `${p}-wall-2`, doors: [4, 5] },
    { id: `${p}-wall-3`, doors: [6, 7] },
    { id: p + "-wall-4", doors: [8, 9] },
  ];
  const commands: Record<string, unknown>[] = rows.map(({ id, doors }, i) => ({
    type: "create_element", elementId: id, kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x, y: y - i * 3000 }, end: { x: x + doors.length * 2500, y: y - i * 3000 } },
  }));
  for (const row of rows) {
    for (const [slot, n] of row.doors.entries()) {
      commands.push({
        type: "save_catalog_entry",
        entry: {
          type: "openings.hardware_set", id: setId(n), name: `Door detailer example ${n}`, closingDevice: "closer",
          holdOpen: "none", pairHardware: "none", handed: "RH", ...(n >= 6
            ? { latching: "none", electrifiedLock: "fail_safe", egressSide: "held_when_locked", mechanicalLock: "none" }
            : { latching: "positive_latch", electrifiedLock: "fail_secure", egressSide: "free" }),
        },
      });
      commands.push({ type: "save_catalog_entry", entry: { type: DETAILING_TYPE, id: setId(n), ...detailing[n] } });
      commands.push({
        type: "create_hosted", elementId: `${p}-door-${n}`, kind: "opening", openingType: "door", mark: mark(n), hostId: row.id,
        s: 1500 + slot * 2500, side: 1, size: { widthMm: 900, heightMm: 2100 },
        values: { "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.door_handing": "RH", "openings.hardware_set": setId(n) },
      });
    }
  }
  // The host runs this hook only on the opt-in Showcase. The synthetic timing
  // example illustrates the message format independently of the door verdicts.
  const sample = formatSteps(["InsideOpen", ...Array<string>(30).fill("Tick"), "Close"], "STR-1");
  commands.push(
    { type: "create_sheet", sheetId: p + "-sheet", number: p === "dd" ? "DD-001" : "DD-001-" + p, name: "DOOR DETAILER / MODEL CHECKS", discipline: "architecture", group: "Openings (add-on)", sortOrder: 902 },
    { type: "create_text_note", itemId: p + "-steps", ownerId: p + "-sheet", at: { x: 35, y: 35 }, width: 540, textSize: 4, paragraphs: [
      { runs: [{ text: "COUNTEREXAMPLE STEPS", bold: true }] },
      { runs: [{ text: "A synthetic 15-second wait, shown " + sample + "." }] },
      { runs: [{ text: "DELAYED EGRESS / PROJECT REQUIREMENTS", bold: true }] },
      { runs: [{ text: mark(8) + " and " + mark(9) + " have the same 30-second setting and immediate commitment. The qualifying press allowance is two seconds." }] },
      { runs: [{ text: mark(8) + " exceeds the 15-second deadline. " + mark(9) + " meets the 30-second deadline. Compare the traces in door_detailer.counterexamples." }] },
      { runs: [{ text: "Each count covers consecutive actions. The total includes every half-second tick." }] },
      { runs: [{ text: "Run door_detailer.counterexamples for " + mark(1) + " and compare with " + mark(2) + ". These checks describe design intent only." }] },
    ] },
  );
  const sourceSheet = p + "-verdict-sheet";
  commands.push(
    { type: "create_sheet", sheetId: sourceSheet, number: p === "dd" ? "DD-378" : "DD-378-" + p, name: "DOOR DETAILER / VERDICT SOURCE", discipline: "architecture", group: "Openings (add-on)", sortOrder: 904 },
    { type: "create_text_note", itemId: p + "-verdict-note", ownerId: sourceSheet, at: { x: 35, y: 35 }, width: 540, textSize: 4, paragraphs: [
      { runs: [{ text: "MAG-1 / PRECOMPUTED VERDICTS", bold: true }] },
      { runs: [{ text: "Compare " + mark(6) + " and " + mark(7) + " with door_detailer.verdict_source. Both use the design timers. The first fails FireRelease and the second passes." }] },
      { runs: [{ text: "The checker precomputes all 16 switch combinations at these timers. Custom timers use the runtime explorer. These checks describe synthetic design intent only." }] },
    ] },
  );
  const sheetId = p + "-replay-sheet";
  commands.push(
    { type: "create_sheet", sheetId, number: p === "dd" ? "DD-305" : "DD-305-" + p, name: "DOOR DETAILER / REPLAY", discipline: "architecture", group: "Openings (add-on)", sortOrder: 903 },
    { type: "create_text_note", itemId: p + "-replay-note", ownerId: sheetId, at: { x: 35, y: 35 }, width: 540, textSize: 4, paragraphs: [
      { runs: [{ text: "REPLAY A FINDING", bold: true }] },
      { runs: [{ text: "In Coordination, open Clashes & Checklist and choose Checks. On local hosts, click Check local replays. Choose Replay on the " + mark(3) + " model finding. Step from the closed leaf to the inside exit and compare the contacts." }] },
      { runs: [{ text: "Compare with " + mark(1) + ". Its two actions change the controller state while the leaf stays closed." }] },
      { runs: [{ text: "Orbit the native single leaf. Open is shown at 90 degrees. No model edits are made. These synthetic checks describe design intent only." }] },
    ] },
  );
  return commands;
}
