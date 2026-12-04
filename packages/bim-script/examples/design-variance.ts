// SPDX-License-Identifier: Apache-2.0
/** A synthetic register preview. Real approval requires the local host's reviewed source bytes and authorized person. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["determination", "question"] },
  parameters: {},
  async run(ctx) {
    ctx.label("Review feasibility and detailed design without editing the baseline");
    const level = building.level(ctx, { name: "Synthetic design review", elevation: units.ft(0) });
    const questionId = ctx.id("variance-question");
    ctx.edit({ type: "add_question", questions: [{ questionId, text: "Which design facts changed between the two sample revisions?",
      askOf: "Design reviewer", anchor: { elementIds: [level] } }] });
    // These are illustrative pins only. A host must check real source and artifact bytes.
    const feasibility = { key: "sample-feasibility", revision: "F1", digest: "sha256:" + "a".repeat(64), page: 1,
      discipline: "mechanical", name: "Synthetic feasibility notes", classification: "coordination" as const };
    const detailed = { key: "sample-detail", revision: "D1", digest: "sha256:" + "b".repeat(64), page: 1,
      discipline: "mechanical", name: "Synthetic design sketch", classification: "coordination" as const };
    const record = (key: string, value: string | number, phase: string, unit?: "mm" | "m") => ctx.decisions.record({
      subject: { kind: "model" }, key, value, unit, decidedBy: "Synthetic engineer", reasoning: "Read the explicitly selected " + phase + " revision.",
    });
    const before = [
      record("variance.clearance", 1000, "feasibility", "mm"),
      record("variance.access", 800, "feasibility", "mm"),
      record("variance.temp_opening", "included", "feasibility"),
      record("variance.fire_rating", "pending", "feasibility"),
    ];
    const after = [
      record("variance.clearance", 1100, "detailed", "mm"),
      record("variance.access", 0.8, "detailed", "m"),
      record("variance.sleeve", "required", "detailed"),
    ];
    const drawings = [{ kind: "drawing" as const, ref: detailed }];
    const preview = await documents.reviewDesignVariances(ctx, {
      discipline: "mechanical", sources: [feasibility, detailed],
      feasibility: [{ id: "sample-f1", questionId, evidence: [{ stage: "filing", ref: feasibility }],
        decisions: before.map((determinationId) => ({ determinationId, source: feasibility })) }],
      detailed: [{ id: "sample-d1", questionId, evidence: [{ stage: "revised_drawing", ref: detailed }],
        decisions: after.map((determinationId) => ({ determinationId, source: detailed })) }],
      reviewed: [
        { fact: { subjectKind: "model", subjectId: null, key: "variance.clearance" }, affected: drawings },
        { fact: { subjectKind: "model", subjectId: null, key: "variance.temp_opening" }, affected: drawings, deletion: detailed },
      ],
    });
    ctx.report("Design variance review only", { ...preview, rows: preview.rows.map(({ fact, state, affected }) => ({ fact, state, affected })) });
  },
});
