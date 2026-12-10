/**
 * 0.9.0 (#355): the keying schedule. A hardware set can record the keyset its cylinders are keyed to (`keyset`, a
 * label such as "KS-A"); the schedule lists every door with the set it names and that set's keyset, so the owner's
 * keying meeting has one list to work from. It reads; it decides nothing, and it keeps no key system, keyway or
 * master level.
 */
import { elementsOfKind, formScheduleSupport, type FormScheduleDef, type FormScheduleDefinition, type FormTemplate, type ModelState } from "@permitzip/bim-kernel";
import { doorOf, resolveSet } from "./door-facts";
import { KEYING_FORM_KIND } from "./ids";
import { quoted } from "./text";

/** One door's row in the keying schedule. */
export interface KeyingRow {
  readonly elementId: string;
  readonly mark: string;
  /** The hardware set the door names, as typed; "" when it names none. */
  readonly hardwareSet: string;
  /** The keyset its saved set records; null when there is none to read, and `note` says why. */
  readonly keyset: string | null;
  readonly note: string | null;
}

const byMark = (a: KeyingRow, b: KeyingRow) => a.mark.localeCompare(b.mark, "en", { numeric: true }) || a.elementId.localeCompare(b.elementId);

/** Every door with the keyset its hardware set records, by mark. */
export function keyingRows(model: Pick<ModelState, "elements">): readonly KeyingRow[] {
  const rows: KeyingRow[] = [];
  for (const el of elementsOfKind(model.elements, "opening")) {
    const door = doorOf(el);
    if (!door) continue;
    const mark = door.mark.trim() || door.id;
    const s = resolveSet(model.elements, door);
    const row = (hardwareSet: string, keyset: string | null, note: string | null): KeyingRow => ({ elementId: door.id, mark, hardwareSet, keyset, note });
    switch (s.s) {
      case "ok":
        rows.push(s.entry.keyset === undefined ? row(s.id, null, "no keyset recorded on the set") : row(s.id, s.entry.keyset, null));
        break;
      case "unset":
        rows.push(row("", null, "no hardware set"));
        break;
      case "dangling":
        rows.push(row(s.id, null, "set not saved in this model"));
        break;
      case "unreadable":
        rows.push(row(s.id, null, "set can't be read"));
        break;
      case "not_text":
      case "padded":
      case "spelled":
        rows.push(row(quoted(s.raw, 40), null, "set not saved in this model"));
        break;
    }
  }
  return rows.sort(byMark);
}

export const KEYING_TEMPLATE: FormTemplate = {
  name: "Keying schedule",
  title: "KEYING SCHEDULE",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "DOOR", value: "{mark}", align: "left" },
      { heading: "HARDWARE SET", value: "{hardwareSet}", align: "left" },
      { heading: "KEYSET", value: "{keyset}", align: "left" },
    ],
  },
  notes: [],
};

function evaluateKeying(model: Pick<ModelState, "elements">, def: FormScheduleDefinition) {
  const rows = keyingRows(model).map((r) => {
    const map = new Map<string, string>([
      ["mark", r.mark],
      ["hardwareSet", r.hardwareSet],
      ["keyset", r.keyset ?? `(${r.note ?? ""})`],
    ]);
    return { ids: [r.elementId], value: (path: string) => map.get(path) ?? "" };
  });
  return formScheduleSupport.listForm(model, def, rows);
}

export const KEYING_FORM: FormScheduleDef = {
  kind: KEYING_FORM_KIND,
  label: "Keying schedule (Openings)",
  evaluate: evaluateKeying,
  template: KEYING_TEMPLATE,
};
