import { appendFederationFieldObservations, federationAt, prepareFederationMilestone, sha256HexOf, verifyFederationArtifactBytes, type Command, type ModelState } from "@permitzip/bim-kernel";

/** A deliberately unissued sheet for the local drawing-pair and milestone workflow. */
export const SHOWCASE_COORDINATION_SHEET = "Q-208";

export function showcaseCoordinationPlate(model: ModelState): readonly Command[] {
  const source = { id: "showcase", modelId: model.modelId, revision: model.revision, contentSha256: sha256HexOf(JSON.stringify(model)), discipline: "Architecture",
    registration: { coordinateSetupId: "showcase-grid", translationMm: [0, 0, 0], rotationDeg: 0 } };
  const base = prepareFederationMilestone({ projectId: "showcase-site", frameId: "showcase-frame", milestoneId: "plan", reviewedOn: "2027-01-05", sources: [source],
    members: [
      { id: "core", sourceId: source.id, elementId: "w-l1-core", state: "linked" },
      { id: "shell", sourceId: source.id, elementId: "w-l2-core", state: "linked" },
    ],
    activities: [{ id: "install", title: "Wall installation", memberIds: ["core", "shell"], start: "2027-01-01", finish: "2027-01-05" }], observations: [] });
  const bytes = new TextEncoder().encode("Synthetic note 17: core wall installation started.");
  const next = appendFederationFieldObservations(base, { milestoneId: "field-review", reviewedOn: "2027-01-12", observations: [
    { memberId: "core", date: "2027-01-08", state: "in-progress", evidenceRef: "field-note-17", fieldEvidence: {
      subject: { kind: "element", sourceId: source.id, elementId: "w-l1-core", sourceRevision: source.revision, sourceSha256: source.contentSha256 },
      artifact: { id: "sample-field-book", revision: "note-17", sha256: sha256HexOf(bytes) }, locator: { kind: "page", page: 2, location: "Core wall" },
      fidelity: "reviewed", completeness: "complete", reviewRef: "synthetic-field-review-17",
    } },
  ] });
  const noBytes = federationAt(next, "2027-01-12");
  const verified = federationAt(next, "2027-01-12", verifyFederationArtifactBytes([bytes]));
  return [
    { type: "create_sheet", sheetId: "sheet-q208-cad", number: SHOWCASE_COORDINATION_SHEET, name: "DRAWING COORDINATION REVIEW",
      discipline: "general", group: "Coordination", sortOrder: 808 },
    { type: "create_text_note", itemId: "note-q208-cad", ownerId: "sheet-q208-cad", at: { x: 41, y: 52 }, width: 625,
      paragraphs: [
        { runs: [{ text: "DRAWING COORDINATION · REVIEW COPY", bold: true }] },
        { runs: [{ text: "This synthetic Showcase plate is not an issued package. The design author's drawings stay authoritative." }] },
        { runs: [{ text: "1. On a level plan, open Spaces → Add drawing. Review the matching DXF and PDF, declared reference files, and common control points. Save a revised pair for review without placing it." }] },
        { runs: [{ text: "2. Review drawing R02 against R01. The coordination register keeps locations and owners, marks affected inputs stale, and lists only current accepted openings." }] },
        { runs: [{ text: "3. Prepare the selected sheet and cited revisions as a local handoff. Compare the exact receipt and then approve or decline. Keep competing signed claims visible in the clarification ledger." }] },
        { runs: [{ text: "4. Under Manage → Coordination playback, open the pinned native snapshots. Review the current and prior milestones in the common frame. A planned finish never implies a site observation." }] },
      ],
    },
    { type: "create_text_note", itemId: "note-q208-field-observations", ownerId: "sheet-q208-cad", at: { x: 41, y: 145 }, width: 430, textSize: 4, paragraphs: [
      { runs: [{ text: "SYNTHETIC FIELD OBSERVATION  /  SOURCE-PINNED", bold: true }] },
      { runs: [{ text: `Core wall before selecting the artifact: ${noBytes[0]!.observed} (${noBytes[0]!.evidenceStatus}).` }] },
      { runs: [{ text: `Core wall with reviewed exact bytes: ${verified[0]!.observed} on ${verified[0]!.evidence!.date}.` }] },
      { runs: [{ text: `Shell wall past its planned finish: ${verified[1]!.observed}. No site evidence, no progress claim.` }] },
      { runs: [{ text: "In Coordination playback, choose the original field artifact separately. Nothing is uploaded or applied." }] },
    ] },
    { type: "add_question", questions: [{ questionId: "showcase-drawing-coordination-question", text: "Are the current source, structural and services reviews all pinned to the same opening location?",
      askOf: "Coordination reviewer", anchor: { elementIds: ["w-l1-core"] } }] },
  ];
}
