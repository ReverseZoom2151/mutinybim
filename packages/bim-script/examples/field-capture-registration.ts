// SPDX-License-Identifier: Apache-2.0
import { checks, defineScript, documents, drafting, units } from "@permitzip/bim-script";

const artifact = { id: "sample-capture", revision: "1", sha256: "3".repeat(64) };
const source = { id: "layout", modelId: "sample-site", revision: 3, contentSha256: "4".repeat(64), discipline: "Layout",
  registration: { coordinateSetupId: "sample-grid", translationMm: [0, 0, 0], rotationDeg: 0 } };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const milestone = checks.federationMilestone({ projectId: "sample-site", frameId: "sample-local", milestoneId: "review-1", reviewedOn: "2026-03-07",
      sources: [source], members: [{ id: "frame-east", sourceId: source.id, elementId: "sample-frame", state: "reviewed", reviewRef: "sample-review" }], activities: [],
      observations: [{ memberId: "frame-east", date: "2026-03-06", state: "in-progress", evidenceRef: "sample-photo", fieldEvidence: {
        subject: { kind: "element", sourceId: source.id, elementId: "sample-frame", sourceRevision: source.revision, sourceSha256: source.contentSha256 },
        artifact, locator: { kind: "location", location: "East frame" }, fidelity: "reviewed", completeness: "complete", reviewRef: "sample-review",
      } }] });
    const controls = [[-50, 1_000, 30, 25, 25], [50, 1_000, 30, 75, 25], [-50, 1_000, -30, 25, 55], [50, 1_000, -30, 75, 55]]
      .map(([x, y, z, px, py], i) => ({ id: `marker-${i}`, modelMm: [x, y, z], imagePx: [px, py] }));
    const registration = { kind: "photo", format: "png", cameraCalibrationRef: "sample-calibration",
      image: { widthPx: 100, heightPx: 80, focalXPx: 500, focalYPx: 500, principalXPx: 50, principalYPx: 40 },
      pose: { eyeMm: [0, 0, 0], lookAtMm: [0, 1_000, 0], up: [0, 0, 1] }, maximumResidualPx: 2, controls };
    const input = { id: "sample-registration", frameId: "sample-local", coordinateSetupId: "sample-grid", memberId: "frame-east",
      observedOn: "2026-03-06", artifact, registration };
    const checked = checks.fieldCaptureRegistration(milestone, input);
    const changed = checks.fieldCaptureRegistration(milestone, { ...input, registration: { ...registration,
      controls: controls.map((p, i) => i === 3 ? { ...p, imagePx: [83, 55] } : p) } });
    ctx.report("Field capture geometry before original byte verification", { checked, changed });

    // Optional Showcase display. This writes no capture attachment or geometry.
    const sheet = documents.sheet(ctx, { number: "Q-211", name: "Synthetic field capture checks" });
    drafting.note(ctx, { view: sheet, at: { x: units.mm(90), y: units.mm(120) }, width: units.mm(380), textHeight: units.mm(4),
      text: ["SYNTHETIC FIELD CAPTURE", `Reviewed input geometry agrees: ${checked.accuracy.withinTolerance}`,
        `Moved landmark agrees: ${changed.accuracy.withinTolerance}`, "Original capture still needs exact byte verification."].join("\n") });
    ctx.note({ publicNote: "Place a synthetic registration summary. No capture is copied and no as-built geometry is inferred." });
    ctx.label("Show the measured photo controls before attaching evidence");
  },
});
