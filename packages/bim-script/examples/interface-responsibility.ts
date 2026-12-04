// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Sample interface level", elevation: units.mm(0) });
    const mm = units.mm;
    const contact = building.wall(ctx, { level, from: { x: mm(500), y: mm(1000) }, to: { x: mm(2500), y: mm(1000) },
      height: mm(2700), thickness: mm(200) });
    const zone = ctx.id("interface-zone");
    ctx.edit({ type: "create_zone", zoneId: zone, name: "Sample foundation interface", purpose: "structural_load_area",
      outline: { levelId: level, outline: [{x:0,y:0},{x:4000,y:0},{x:4000,y:2500},{x:0,y:2500}] } });
    const draft = documents.responsibilityProposal(ctx, { item: { kind: "finding", id: "sample-foundation", title: "Foundation interface responsibility",
      ownerId: "coordination-lead", discipline: "structural" }, subjectIds: [contact], zoneId: zone, levelId: level, lineageId: "main",
      at: { x: mm(1000), y: mm(1000), z: mm(0) },
      scope: {
        parties: [{ id: "supplier", name: "Sample supplier" }, { id: "customer", name: "Sample customer" }],
        claims: [{ role: "supply", state: "unresolved", candidates: ["supplier", "customer"], note: "The scope lists both parties but assigns neither." },
          { role: "design", state: "named", partyId: "customer", note: "Proposed for discipline review." },
          { role: "install", state: "unresolved", candidates: ["customer"], note: "No order authorizes installation." },
          { role: "verify", state: "unresolved", candidates: [], note: "An independent verifier has not been nominated." }],
        deliverables: [{ id: "support-reactions", name: "Equipment support reactions", role: "design", state: "missing" }],
      },
    });
    ctx.report("Register item for review", draft);
    ctx.report("Responsibility matrix", documents.responsibilityMatrix([draft], draft.basis.inputs));
    ctx.note({ publicNote: "Drafted a synthetic foundation interface matrix. Neither party was assigned by the script." });
    ctx.label("Draft a supplier/customer responsibility matrix");
  },
});
