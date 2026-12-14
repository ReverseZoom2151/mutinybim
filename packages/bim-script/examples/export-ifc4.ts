/**
 * Export IFC4 for a deliverable that requires it: build a small room and queue
 * two IFC files of it, IFC 4.3 (the default) and IFC4 ADD2 TC1
 * (`schema: "IFC4"`). Many engineering deliverables, and checkers built on
 * IfcOpenShell, still ask for IFC4.
 *
 * With the compatible profile selected here, anything IFC 4.3 has that IFC4 lacks (an IfcKerb, an
 * IfcBuiltSystem, a 4.3-only type such as a RESERVATION zone) is written as
 * its nearest IFC4 equivalent, USERDEFINED with the original word in
 * ObjectType, and the export's warnings name each one. Nothing is written
 * that IFC4 doesn't define.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- export-ifc4`. On the tool
 * server, check the export manifest in the preview and approve the edit.
 * Download links or local paths arrive with the successful apply.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, {
      level,
      points: [at(0, 0), at(20, 0), at(20, 15), at(0, 15)],
      closed: true,
      thickness: units.in(6),
      height: ft(10),
    });

    // The default: IFC 4.3 ADD2.
    documents.exportModel(ctx, { format: "ifc", scope: "model", fileName: "room-ifc43.ifc", label: "Room (IFC 4.3)" });
    // The same model as IFC4 ADD2 TC1: FILE_SCHEMA(('IFC4')).
    documents.exportModel(ctx, { format: "ifc", scope: "model", schema: "IFC4", ifc4Profile: "compatible", fileName: "room-ifc4.ifc", label: "Room (IFC4)" });

    ctx.note({ publicNote: "Built a 20 x 15 ft room and queued IFC 4.3 and IFC4 exports of the model." });
    ctx.label("Built a room and queued IFC 4.3 and IFC4 exports");
  },
});
