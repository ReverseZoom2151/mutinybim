// SPDX-License-Identifier: Apache-2.0
/**
 * Check the model's IFC export against IDS files, the way a client's BIM
 * manager would hand them over.
 *
 * `ifc.checkIds` runs the same IFC writer as an export, reads the file back
 * and checks it against one buildingSMART IDS 1.0 document, given as text (a
 * script can't open files). It answers pass, fail or not checked, and names
 * each failing door by its GlobalId and by the model element it came from.
 *
 * This first step reads one specification on IFCDOOR with one requirement:
 * a literal Name, or one literal text property in a named property set. Any
 * other IDS is "not_checked" with the reason, never a pass.
 *
 * The script draws a wall with two doors, then checks three IDS documents:
 * every door is new work (passes), every door is named D-1 (fails on D-2),
 * and every door has a classification (not checked yet). Showcase sheet
 * G-944 shows the same three on the Showcase's own doors. Run it:
 * `npm run example -- ifc-check-ids`. Makes no file; the doors are the only edits.
 */
import { building, defineScript, ifc, units } from "@permitzip/bim-script";

/** One IDS 1.0 document with one door specification and the requirement given. */
function doorIds(name: string, requirement: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>${name}</title></info>
  <specifications>
    <specification name="${name}" ifcVersion="IFC4X3_ADD2">
      <applicability minOccurs="1" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>${requirement}</requirements>
    </specification>
  </specifications>
</ids>`;
}

const NEW_WORK = doorIds("Every door is new work", `
        <property dataType="IFCLABEL">
          <propertySet><simpleValue>MutinyBIM_Organization</simpleValue></propertySet>
          <baseName><simpleValue>Status</simpleValue></baseName>
          <value><simpleValue>NEW</simpleValue></value>
        </property>`);
const NAMED_D1 = doorIds("Every door is named D-1", `
        <attribute>
          <name><simpleValue>Name</simpleValue></name>
          <value><simpleValue>D-1</simpleValue></value>
        </attribute>`);
const CLASSIFIED = doorIds("Every door is classified", `
        <classification>
          <system><simpleValue>Uniclass 2015</simpleValue></system>
        </classification>`);

export default defineScript({
  kind: "layout",
  // It checks the file an export of the whole model writes.
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Added two doors and checked them in the IFC export against three IDS files." },
  run(ctx) {
    const mm = units.mm;
    const level = building.level(ctx, { name: "IDS check", elevation: mm(0) });
    const wall = building.wall(ctx, { level, from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, thickness: mm(150), height: mm(2700) });
    building.door(ctx, { wall, along: mm(1500), width: mm(914), height: mm(2134), mark: "D-1" });
    building.door(ctx, { wall, along: mm(4500), width: mm(914), height: mm(2134), mark: "D-2" });

    // The export is written once for the three checks: the script edits nothing in between.
    for (const [name, ids] of [["New work", NEW_WORK], ["Named D-1", NAMED_D1], ["Classified", CLASSIFIED]] as const) {
      const result = ifc.checkIds(ctx, ids);
      const spec = result.specs[0];
      ctx.report(name, spec
        ? { status: spec.status, doors: spec.applicable, passed: spec.passed, failed: spec.failed.map((f) => `${f.elementId ?? f.globalId}: ${f.reason}`) }
        : { status: result.status, reason: result.reason });
    }
    ctx.label("Check two doors against three IDS files");
  },
});
