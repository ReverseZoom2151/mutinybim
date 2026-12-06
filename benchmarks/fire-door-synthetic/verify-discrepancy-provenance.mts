// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { applyChangeset, DEFAULT_SETTINGS, evidenceOfRecord, planCommit, resolveDocumentEvidence, withUpgradePolicy,
  type Changeset, type DocumentEvidenceAnchor, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checkScriptOutput, checks, defineScript, documents, runScript, sliceModel, units } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { PDFDocument } from "pdf-lib";

// Authored synthetic values, not code tables or design recommendations.
const doorId = "witness-door";
const currentRule = "rule:fixture-current";
const otherRule = "rule:fixture-other";
const mark = "SYN-01";
const fixtureId = "synthetic-door-discrepancies";
const stamp = "2026-12-06T00:00:00.000Z";
const authored = {
  baseline: { key: "fixture.model_baseline", id: "model-baseline", page: 1 },
  design: { key: "fixture.design_value", id: "design-reference", page: 2 },
  intendedMapping: { key: "fixture.intended_mapping", id: "intended-mapping", page: 3 },
  savedMapping: { key: "fixture.saved_mapping", id: "saved-mapping", page: 3 },
  closure: { key: "fixture.closure", id: "closure-table-row", page: 4 },
} as const;
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
installFirstPartyAddOns();
const features = serverProtocol().features;
const negotiated = new Set(features);
const root: ModelState = { modelId: fixtureId, revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const source = await PDFDocument.create();
source.setTitle("Synthetic review source");
source.setCreationDate(new Date(stamp));
source.setModificationDate(new Date(stamp));
const sourcePages = [
  ["Synthetic model baseline", "SYN-01 originally stored: 90 min."],
  ["Synthetic design entry", "Reference entry: 1.5 h. Planted divergent entry: 0.75 h."],
  ["Synthetic mapping ledger", "Intended fixture-current R1. Planted mapping fixture-other R0."],
  ["Synthetic closure table", "SYN-01 status options: comparison_recorded and held."],
] as const;
for (const [title, example] of sourcePages) {
  const page = source.addPage();
  page.drawText(title, { x: 30, y: 680, size: 18 });
  page.drawText(example, { x: 30, y: 650, size: 11 });
  page.drawText("Test witness only. No engineering code or approved decision is included.", { x: 30, y: 625, size: 11 });
}
const documentBytes = await source.save();
const document = await PDFDocument.load(documentBytes);
const asset = { assetRef: "synthetic-record-source.pdf", kind: "pdf" as const, pages: document.getPageCount(), bytes: documentBytes };
const pin = (page: number): DocumentEvidenceAnchor => ({ assetRef: asset.assetRef, digest: `sha256:${sha(documentBytes)}`,
  reading: "direct", locator: { kind: "pdf_page", page } });

type Variant = "baseline" | "planted_model_value" | "planted_rule_mapping" | "planted_design_value" | "held_closure" | "unread_design";
async function saveFixture(variant: Variant) {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Fixture level", elevation: units.ft(0) });
      const wall = building.walls(ctx, { level, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(28), y: units.ft(0) }],
        thickness: units.in(8), height: units.ft(10) }).element(1);
      building.door(ctx, { id: doorId, wall, along: units.ft(6), width: units.in(36), mark, fireRating: variant === "planted_model_value" ? "20 min" : "90 min" });
      building.door(ctx, { id: "same-mark-not-reviewed", wall, along: units.ft(20), width: units.in(36), mark, fireRating: "45 min" });
      ctx.edit({ type: "create_element_type", typeId: "fixture-wall-type", name: "Synthetic host", forKinds: ["wall"], values: { "arch.fire_resistance": 2 } });
      ctx.edit({ type: "set_element_type", elementIds: [wall], typeId: "fixture-wall-type" });
      documents.schedule(ctx, { id: "review-door-list", name: "Fixture door rows", classes: ["arch.door"], columns: ["mark", "fire_rating"] });
      ctx.decisions.record({ determinationId: "fixture-edition", subject: { kind: "model" }, key: "code_of_record.building", value: "Synthetic Fixture Instrument",
        edition: "R1", status: "recorded", decidedBy: "Synthetic reviewer", decidedAt: stamp, reasoning: "Test source only." });
      for (const [ruleId, edition] of [["fixture-current", "R1"], ["fixture-other", "R0"]] as const) {
        documents.addCodeReference(ctx, { ruleId, title: "Synthetic mapping row", summary: "Saved fixture citation without any code rule.", discipline: "architecture",
          citation: { instrument: "Synthetic Fixture Instrument", edition, section: "S-FIXTURE" }, elementIds: [doorId],
          verifiedBy: "Synthetic reviewer", verifiedAt: stamp, evidence: [pin(3)] });
      }
      const put = (locator: typeof authored[keyof typeof authored], value: string | number, unit?: string) => {
        const evidence = pin(locator.page);
        const draft = locator === authored.design && variant === "unread_design";
        ctx.decisions.record({ determinationId: locator.id, key: locator.key, subject: { kind: "element", id: doorId }, value,
          ...(unit ? { unit } : {}), inputs: [{ key: "fixture.document_locator", evidence: draft ?
            { ...evidence, reading: "ocr_pending" } : evidence }], status: draft ? "draft" : "recorded", decidedBy: "Synthetic reviewer", decidedAt: stamp,
          reasoning: "Separate record for the synthetic provenance controls." });
      };
      put(authored.baseline, 90, "min");
      put(authored.design, variant === "planted_design_value" ? 0.75 : 1.5, "h");
      put(authored.intendedMapping, currentRule);
      put(authored.savedMapping, variant === "planted_rule_mapping" ? otherRule : currentRule);
      put(authored.closure, variant === "held_closure" ? "held" : "comparison_recorded");
    },
  });
  const preview = await runScript(script, { values: {}, scriptHash: fixtureId, slice: sliceModel(root, script.manifest.reads, [], features) });
  const checked = checkScriptOutput(root, preview, { features, pictures: false });
  assert.ok(checked.ok && preview.kind === "edits", JSON.stringify(checked));
  let saved = root;
  const history: Changeset[] = [];
  for (const [i, command] of preview.batches.entries()) {
    const commit = withUpgradePolicy((feature) => negotiated.has(feature), () => planCommit(saved, [], {
      actor: { id: "synthetic-reviewer", name: "Synthetic reviewer", kind: "human" }, baseRevision: saved.revision,
      idempotencyKey: `${fixtureId}-${i}`, command,
    }, () => stamp, history));
    if (!commit.ok) throw new Error(commit.error.message);
    history.push(commit.changeset);
    saved = applyChangeset(saved, commit.changeset);
  }
  return JSON.parse(JSON.stringify(saved)) as ModelState;
}

function authoredRecord(model: ModelState, locator: typeof authored[keyof typeof authored]) {
  const record = model.elements[locator.id];
  assert.ok(record?.kind === "determination" && record.determination.subject.kind === "element" && record.determination.subject.id === doorId);
  assert.equal(record.determination.key, locator.key);
  const status = record.determination.status;
  assert.ok(status === "recorded" || locator === authored.design && status === "draft");
  const evidence = evidenceOfRecord(record);
  assert.equal(evidence.length, 1);
  assert.deepEqual(evidence[0]?.locator, pin(locator.page).locator);
  const resolved = resolveDocumentEvidence(evidence[0], asset);
  return { id: record.id, version: record.version, value: record.determination.value,
    unit: record.determination.unit, status, document: resolved, direct: status === "recorded" && resolved.reading === "direct" };
}

async function receipt(model: ModelState) {
  const expectedModel = authoredRecord(model, authored.baseline);
  const design = authoredRecord(model, authored.design);
  const storedRule = authoredRecord(model, authored.savedMapping);
  const expectedRule = authoredRecord(model, authored.intendedMapping);
  const closure = authoredRecord(model, authored.closure);
  assert.ok(typeof storedRule.value === "string" && typeof expectedRule.value === "string" && storedRule.direct && expectedRule.direct);
  const rule = model.elements[storedRule.value];
  const targetRule = model.elements[expectedRule.value];
  assert.ok(rule?.kind === "rule" && targetRule?.kind === "rule");
  const spec = { modelId: model.modelId, revision: model.revision, scheduleViewId: "review-door-list", adoptedDeterminationId: "fixture-edition",
    codeReferenceId: rule.id, doorIds: [doorId] };
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: [...new Set(Object.values(model.elements).map((el) => el.kind))] }, parameters: {},
    run(ctx) { ctx.report("Exact native source receipt", checks.reviewDoorRatingSources(ctx, spec)); } });
  const before = sha(JSON.stringify(model));
  const read = await runScript(script, { values: {}, scriptHash: "read-synthetic-door-source", slice: sliceModel(model, script.manifest.reads, [], features) });
  assert.ok(read.kind === "edits" && read.batches.length === 0);
  const native = read.report?.[0]?.value as ReturnType<typeof checks.reviewDoorRatingSources> | undefined;
  assert.ok(native && native.status !== "unavailable" && native.items.length === 1 && native.items[0]?.id === doorId);
  const item = native.items[0];
  assert.ok(item && "door" in item && item.door && item.schedule?.rowKey && item.door.ratingHours != null);
  assert.equal(item.door.mark, mark);
  assert.ok(typeof expectedModel.value === "number" && typeof design.value === "number" && expectedModel.unit === "min" && design.unit === "h");
  assert.ok(closure.direct && (closure.value === "held" || closure.value === "comparison_recorded"));
  const modelDifference = expectedModel.direct && Math.abs(item.door.ratingHours * 60 - expectedModel.value) > 1e-8;
  const mappingDifference = storedRule.value !== expectedRule.value;
  const designDifference = design.direct && expectedModel.direct && Math.abs(design.value * 60 - expectedModel.value) > 1e-8;
  const unresolved = [
    ...(modelDifference ? ["model_differs_from_saved_baseline"] : []),
    ...(mappingDifference ? ["saved_rule_pointer_differs_from_authored_pointer"] : []),
    ...(designDifference ? ["design_entry_differs_from_saved_baseline"] : []),
  ];
  assert.equal(sha(JSON.stringify(model)), before);
  return { modelId: model.modelId, revision: model.revision, snapshotSha256: before,
    door: { id: item.id, version: item.door.version, mark, observedHours: item.door.ratingHours }, schedule: item.schedule,
    closure, expectedModel, design, storedRule, expectedRule,
    mapping: { observedCitation: rule.rule.citation, intendedCitation: targetRule.rule.citation, savedSourceReview: native.status, sourceGaps: item.missing },
    discrepancies: unresolved, notChecked: design.direct ? [] : ["design_source_not_direct"],
    notEvaluated: ["cause", "impact_on_compliance", "required_rating", "field_approval", "human_identity"] };
}

const variants: readonly Variant[] = ["baseline", "planted_model_value", "planted_rule_mapping", "planted_design_value", "held_closure", "unread_design"];
const expected = [[], ["model_differs_from_saved_baseline"], ["saved_rule_pointer_differs_from_authored_pointer"], ["design_entry_differs_from_saved_baseline"], [], []];
const changedRecord = [null, doorId, authored.savedMapping.id, authored.design.id, authored.closure.id, authored.design.id];
const receipts = [];
const base = await saveFixture("baseline");
for (const [i, variant] of variants.entries()) {
  const saved = variant === "baseline" ? base : await saveFixture(variant);
  assert.deepEqual(Object.keys(saved.elements), Object.keys(base.elements));
  // Dependency fingerprints are derived from the native subject snapshot, not authored values.
  const authoredBytes = (el: typeof saved.elements[string]) => {
    if (el.kind !== "determination") return JSON.stringify(el);
    const { reliance, ...body } = el.determination;
    return JSON.stringify({ ...el, determination: body });
  };
  assert.deepEqual(Object.keys(saved.elements).filter((id) => authoredBytes(saved.elements[id]!) !== authoredBytes(base.elements[id]!)),
    changedRecord[i] ? [changedRecord[i]] : []);
  const report = await receipt(saved);
  assert.deepEqual(report.discrepancies, expected[i]);
  assert.deepEqual(report.notChecked, variant === "unread_design" ? ["design_source_not_direct"] : []);
  assert.equal(report.closure.value, variant === "held_closure" ? "held" : "comparison_recorded");
  assert.deepEqual(report.mapping.sourceGaps, variant === "planted_rule_mapping" ? ["different_adopted_edition"] : []);
  assert.equal(report.mapping.savedSourceReview, variant === "planted_rule_mapping" ? "not_checked" : "sources_ready_for_human_review");
  receipts.push({ variant, changedRecord: changedRecord[i], ...report });
}
console.log(JSON.stringify({ kind: "synthetic-door-discrepancy-provenance", cases: receipts }, null, 2));
