import assert from "node:assert/strict";
import { readStep, type ReadEntity } from "@permitzip/bim-ifc";
import { planCommit, withUpgradePolicy, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { IfcText } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { fixtureModel } from "./fixture.mts";

export const PROJECT = { id: "formal-ifc-fixture", name: "Synthetic verification wall" };
export const STAMP = "2026-11-25T00:00:00.000Z";
export const ACTOR: Actor = { id: "formal-fixture", name: "Synthetic fixture", kind: "human" };

export function blankModel(): ModelState {
  return { ...fixtureModel("missing", false), revision: 0 as ModelState["revision"], elements: {} };
}

export function only(text: string, type: string, predicate: (row: ReadEntity) => boolean = () => true): ReadEntity {
  const rows = [...readStep(text).entities.values()].filter((row) => row.type === type && predicate(row));
  assert.equal(rows.length, 1, "Expected one fixture entity " + type);
  return rows[0]!;
}

export function replaceRow(text: string, row: ReadEntity, rewrite: (line: string) => string): string {
  const re = new RegExp("^#" + row.id + "=.*;\\r?$", "m");
  assert(re.test(text), "Fixture must have a single-line STEP record");
  return text.replace(re, rewrite);
}

export function stepShuffle(text: string) {
  // Synthetic exporter output is one row per line. Quoted labels, which can
  // contain characters such as #164, are left exactly as written.
  const parts = text.match(/^([\s\S]*?\nDATA;\n)([\s\S]*?)(ENDSEC;[\s\S]*)$/);
  assert(parts);
  const rows = parts[2]!.trimEnd().split("\n");
  assert(rows.every((line) => /^#\d+=.*;\r?$/.test(line)));
  const renumber = (row: string) => row.replace(/'(?:''|[^'])*'|#(\d+)/g,
    (matched, id?: string) => id ? "#" + (100_000 + Number(id) * 2) : matched);
  return parts[1] + rows.reverse().map(renumber).join("\n") + "\n" + parts[3];
}

function forProfile(text: string, metres = false): string {
  const current = text.replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC4X3_ADD2'));");
  return metres ? current.replace("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)", "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)") : current;
}

/**
 * Independently authored STEP, not an edited native export. It uses metre
 * coordinates, an authored wall frame, an elevated storey, and one unknown
 * property that the conversion cannot silently count as preserved.
 */
export function foreignFixture(): string {
  const t = IfcText.start();
  t.storey("Upper", 4);
  const wall = t.product("Upper", "IFCWALL", "Foreign wall", [0.25, 1.5, 0], t.body([
    t.extrude(t.rect(5, 0.2, [2.5, 0]), 3),
  ]), ".STANDARD.", { axis: [0, 1, 0] });
  t.pset("SyntheticForeignFacts", [wall], { FabricationNote: "For tests only" });
  return forProfile(t.text(), true);
}

/** Same closed occurrence classes, with every outcome above the receipt's detail cap. */
export function cappedFixture(n: number): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const geometry = t.body([t.extrude(t.rect(5000, 200, [2500, 0]), 3000)]);
  const orphanShape = t.body([t.extrude(t.rect(900, 50), 2100)]);
  for (let i = 0; i < n; i++) {
    t.product("Level 1", "IFCWALL", "Editable " + i, [0, 6000 * i, 0], geometry, ".STANDARD.");
    t.product("Level 1", "IFCDOOR", "Orphan " + i, [10000, 6000 * i, 0], orphanShape, "2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$");
    // Its placement exists but geometry is intentionally absent.
    t.product("Level 1", "IFCSLAB", "Unreadable " + i, [20000, 6000 * i, 0], null, ".FLOOR.");
  }
  return forProfile(t.text());
}

export function placedModel() {
  let model = fixtureModel();
  let step = 0;
  for (const command of [
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 123000, northSouth: 456000, elevation: 7000 } },
    { type: "set_true_north", angleDeg: 90 },
  ] as const) {
    const next = withUpgradePolicy(() => true, () => planCommit(model, [], {
      idempotencyKey: "formal-site-" + (++step), actor: ACTOR, baseRevision: model.revision, command,
    }, () => STAMP));
    assert(next.ok, next.ok ? undefined : next.error.message);
    model = next.model;
  }
  return model;
}
