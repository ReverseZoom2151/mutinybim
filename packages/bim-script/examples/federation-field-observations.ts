/**
 * Synthetic local receipt. Pass preview_sample_sheet false for no model edits.
 * Real binary artifacts stay local and are checked by the viewer or CLI.
 */
import { checks, defineScript, documents, drafting, units } from "@permitzip/bim-script";

const artifactText = "Synthetic note 17: core wall installation started.";
const artifact = { id: "sample-field-book", revision: "note-17", sha256: "12481ab74577ec1583a347ea0f4a1a7e260a822bb603818000fdd3f8be47c23e" };
const source = { id: "arch", modelId: "synthetic-coordination", revision: 3, contentSha256: "1".repeat(64), discipline: "Architecture",
  registration: { coordinateSetupId: "demo-grid", translationMm: [0, 0, 0], rotationDeg: 0 } };
const fieldEvidence = {
  subject: { kind: "element", sourceId: source.id, elementId: "core-wall", sourceRevision: source.revision, sourceSha256: source.contentSha256 },
  artifact, locator: { kind: "page", page: 2, location: "Core wall" }, fidelity: "reviewed", completeness: "complete", reviewRef: "synthetic-review-17",
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: { preview_sample_sheet: { type: "boolean", label: "Preview synthetic field observation notes", default: true } },
  run(ctx, v) {
    const planned = checks.federationMilestone({ projectId: "synthetic-site", frameId: "demo-grid", milestoneId: "plan", reviewedOn: "2027-01-05", sources: [source],
      members: [{ id: "core", sourceId: source.id, elementId: "core-wall", state: "linked" },
        { id: "shell", sourceId: source.id, elementId: "shell-wall", state: "provisional" }],
      activities: [{ id: "install", title: "Wall installation", memberIds: ["core", "shell"], start: "2027-01-01", finish: "2027-01-05" }], observations: [] });
    const next = checks.federationFieldObservations(planned, { milestoneId: "field-review", reviewedOn: "2027-01-12", observations: [
      { memberId: "core", date: "2027-01-08", state: "in-progress", evidenceRef: "field-note-17", fieldEvidence },
      { memberId: "shell", date: "2027-01-08", state: "complete", evidenceRef: "field-note-17", fieldEvidence: {
        ...fieldEvidence, subject: { ...fieldEvidence.subject, elementId: "shell-wall" }, completeness: "incomplete",
      } },
    ] });
    const missing = checks.federationProgress(next, "2027-01-12");
    const verified = checks.federationProgress(next, "2027-01-12", [artifactText]);
    ctx.report("Field progress, before and after byte verification", { previous: planned.sha256, next: next.sha256, missing, verified });
    if (!v.preview_sample_sheet) return;
    ctx.note({ publicNote: "Add a synthetic field evidence review note. No source model or progress record is changed." });
    ctx.label("Preview synthetic field evidence notes only");
    const sheet = documents.sheet(ctx, { number: "Q-209", name: "Synthetic field observation evidence" });
    drafting.note(ctx, { view: sheet, at: { x: units.mm(90), y: units.mm(120) }, width: units.mm(380), textHeight: units.mm(4),
      text: ["SYNTHETIC FIELD EVIDENCE  /  OBSERVED AND PLANNED ARE SEPARATE",
        `Core wall before loading the artifact: ${missing[0]?.observed}`, `Core wall with exact reviewed bytes: ${verified[0]?.observed}`,
        `Shell wall: ${verified[1]?.observed} (${verified[1]?.evidenceStatus}). Past planned finish is not progress.`].join("\n") });
  },
});
