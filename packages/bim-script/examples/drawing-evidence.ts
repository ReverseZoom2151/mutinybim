/** Pin competing synthetic measurements without letting the proposed OCR become a decision. */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: { report_only: { type: "boolean", label: "Report pinned evidence without adding decisions", default: false } },
  reads: { kinds: ["determination"] },
  run(ctx, values) {
    // The originals in fixtures are opened locally by digest, not by their filename.
    const sheet = { assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35", revisionLabel: "R02", claimGroup: "clearance" } as const;
    const prior = { ...sheet, digest: "sha256:6ad9d23e69ee61d4c4bf5b2aa6100f465ffe5715ef070b0a8056554d53bf7e8c", revisionLabel: "R01" } as const;
    const page = { kind: "pdf_page", page: 2, region: { left: 0.1, top: 0.2, right: 0.76, bottom: 0.32 } } as const;
    const common = { subject: { kind: "model" }, key: "demo.evidence_clearance", unit: "mm", decidedBy: "Synthetic reviewer" } as const;
    if (values.report_only) {
      ctx.report("Exact drawing and cell evidence", ctx.decisions.storybook({ key: common.key, includeEvidence: true, includeSuperseded: true, limit: 6 }).entries);
      return;
    }
    const basis = ctx.decisions.record({ ...common, title: "Earlier synthetic clearance", value: 800,
      reasoning: "The exercise geometry had a different dimension in the earlier synthetic revision.",
      inputs: [{ key: "drawing.prior", value: 800, unit: "mm", evidence: { ...prior, reading: "direct", locator: page } }],
    });
    ctx.decisions.supersede({ determinationId: basis, title: "Synthetic clearance sources disagree", value: "Unresolved source disagreement",
      decidedBy: common.decidedBy, confidence: "medium",
      reasoning: "Keep both current conflicting observations visible for a person to reconcile. The old drawing remains pinned in history.",
      inputs: [
        { key: "drawing.clearance", value: 950, unit: "mm", evidence: { ...sheet, reading: "direct", locator: page } },
        { key: "schedule.clearance", value: 900, unit: "mm", evidence: {
          assetRef: "b01-synthetic-clearances.xlsx", digest: "sha256:411e15a6b63924403643b5357fdc8bbd50b7b8f71bc37de6f77ae55ee8e45270",
          revisionLabel: "Issued 01", claimGroup: "clearance", reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" },
        } },
      ],
    });
    ctx.decisions.record({ ...common, title: "Synthetic OCR reading to check", value: 905, status: "draft",
      reasoning: "The proposed scan reading has not been checked against the original.",
      inputs: [{ key: "scan.clearance", value: 905, unit: "mm", evidence: { ...sheet, reading: "ocr_pending", locator: page } }],
    });
    ctx.report("Exact drawing and cell evidence", ctx.decisions.storybook({ key: common.key, includeEvidence: true, includeSuperseded: true, limit: 6 }).entries);
    ctx.report("OCR awaiting review", ctx.decisions.storybook({ key: common.key, pendingEvidenceOnly: true, limit: 6 }).entries);
    ctx.label("Pin synthetic drawing evidence and queue the unchecked OCR reading");
  },
});
