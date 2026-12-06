/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_SETTINGS, asRevision, buildSheetSceneFor, planCommit, withUpgradePolicy,
  type Command, type DocumentEvidenceAnchor, type ModelState,
} from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from "pdf-lib";
import { modelFileText, runMutiny, type MutinyIo } from "../src";

const features = ["graph:determinations", "graph:document_evidence", "questions:threads"];
const time = "2026-12-05T12:00:00.000Z";
const init: ModelState = { modelId: "synthetic-clarification", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const hash = (bytes: Uint8Array | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const names = ["filing", "query", "response", "revised_drawing"] as const;
const pagePin = (assetRef: string, digest: string, page: number): DocumentEvidenceAnchor => ({
  assetRef, digest, reading: "direct", locator: { kind: "pdf_page", page },
});

async function apply(model: ModelState, run: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["sheet", "question", "determination"] }, parameters: {}, run });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:synthetic-retained-review" });
  if (result.kind !== "edits") throw new Error("Missing native edits");
  return result.batches.reduce((head: ModelState, command: Command) => {
    const next = withUpgradePolicy((feature) => features.includes(feature), () => planCommit(head, [], {
      baseRevision: head.revision, idempotencyKey: `retained-review-${head.revision}`,
      actor: { id: "synthetic-actor", kind: "human", name: "Synthetic fixture" }, command,
    }, () => time));
    if (!next.ok) throw new Error(next.error.message);
    return next.model;
  }, model);
}

function decodedPage(doc: PDFDocument, number: number): Buffer[] {
  const content = doc.getPage(number - 1).node.Contents();
  if (!content) throw new Error("Missing actual page stream");
  return (content instanceof PDFArray ? content.asArray() : [content]).map((v) => {
    const stream = doc.context.lookup(v);
    if (!(stream instanceof PDFRawStream)) throw new Error("Missing raw page stream");
    return Buffer.from(decodePDFRawStream(stream).decode());
  });
}

async function makePdf(label: string, subject?: string) {
  const doc = await PDFDocument.create();
  if (subject) doc.setSubject(subject);
  doc.addPage([180, 90]).drawText(label, { x: 10, y: 30, size: 10 });
  return doc.save();
}

async function fixture(dirtyResponse = false) {
  const drawingModel = await apply(init, (ctx) => {
    building.level(ctx, { id: "L1", name: "Synthetic level", elevation: units.mm(0) });
    const sheet = documents.sheet(ctx, { id: "synthetic-sheet", number: "A-271", name: "Revised opening" });
    ctx.edit({ type: "create_text_note", itemId: "drawing-note", ownerId: sheet, at: { x: 60, y: 40 }, width: 140, textSize: 4,
      paragraphs: [{ runs: [{ text: "Revised opening geometry" }] }] });
  });
  const nativeSheet = Object.values(drawingModel.elements).find((el) => el.kind === "sheet");
  if (!nativeSheet) throw new Error("Missing saved native sheet");
  const { bytes: nativeBytes } = await renderSheetPdf(buildSheetSceneFor(drawingModel, nativeSheet.id, {
    projectName: "Synthetic project", projectNumber: "", firmName: "",
  }), { title: "Native revision drawing", modelRevision: drawingModel.revision, snapshotSha256: hash(modelFileText(drawingModel)).slice(7), renderer: "Mutiny" });
  // This fresh synthetic candidate is what the reviewer pins, not an audience
  // clearance claim for the original's document-level metadata.
  const nativeDoc = await PDFDocument.load(nativeBytes);
  const compiled = await PDFDocument.create();
  compiled.addPage([180, 90]).drawText("Revision cover", { x: 10, y: 30, size: 10 });
  const [copy] = await compiled.copyPages(nativeDoc, [0]);
  compiled.addPage(copy!);
  const revised = await compiled.save();
  expect(decodedPage(await PDFDocument.load(revised), 2)).toEqual(decodedPage(nativeDoc, 1));
  const parts: Record<typeof names[number], Uint8Array> = {
    filing: await makePdf("Original filing opening 304.8 mm"),
    query: await makePdf("Please clarify the opening width"),
    response: await makePdf("Response opening 310 mm", dirtyResponse ? "Private note: SYNTHETIC-NOT-FOR-OUTPUT" : undefined),
    revised_drawing: revised,
  };
  const reviewedStages = names.map((stage) => ({
    stage, recordId: `${stage}-decision`, anchor: pagePin(stage, hash(parts[stage]), stage === "revised_drawing" ? 2 : 1),
  }));
  const saved = await apply(drawingModel, (ctx) => {
    const qId = documents.addQuestion(ctx, {
      id: "rfi-1", number: "RFI-1", text: "Confirm the opening width.", askOf: "Not an access grant", point: { levelId: "L1", position: { x: 0, y: 0 } },
    });
    for (const stage of reviewedStages) {
      const value = stage.stage === "filing" ? 304.8 : stage.stage === "response" ? 310 : 1;
      const anchors = stage.stage === "revised_drawing"
        // A saved human locator alone cannot prove a page exists.
        ? [stage.anchor, pagePin(stage.anchor.assetRef, stage.anchor.digest, 3)] : [stage.anchor];
      ctx.edit({
        type: "record_determination", determinationId: stage.recordId, subject: { kind: "model" },
        key: stage.stage === "filing" || stage.stage === "response" ? "sample.opening_width" : `sample.${stage.stage}`,
        reasoning: "Fixture", privateNote: "SYNTHETIC-NOT-FOR-OUTPUT", value,
        ...(value > 1 ? { unit: "mm" } : {}), decidedBy: "Synthetic human label", confidence: "medium", status: "recorded",
        inputs: anchors.map((evidence, i) => ({ key: `source-${i}`, evidence })),
        links: [{ target: { kind: "question", id: qId }, relation: "decided_from" }],
      });
    }
  });
  const rules = [{ id: "secret-marker", category: "internal_note", phrase: "SYNTHETIC-NOT-FOR-OUTPUT", audiences: ["submission" as const] }];
  const snapshot = modelFileText(saved);
  const dir = await mkdtemp(join(tmpdir(), "mutiny-retained-clarification-"));
  const at = (name: string) => join(dir, name);
  await Promise.all([
    writeFile(at("native.model.json"), snapshot), writeFile(at("rules.json"), JSON.stringify(rules)),
    ...names.map((stage) => writeFile(at(`retained-${stage}.pdf`), parts[stage])),
  ]);
  await writeFile(at("prior-audience-input.json"), JSON.stringify({
    audience: "submission", rules, files: [...names].sort().map((id) => ({ id, kind: "pdf", sha256: hash(parts[id]), file: `retained-${id}.pdf` })),
  }));
  const prior = invoke(["audience-preflight", at("prior-audience-input.json"), "--json"]);
  const audienceCheck = JSON.parse(prior.stdout);
  if (dirtyResponse) {
    expect(audienceCheck).toMatchObject({ status: "blocked", findings: expect.arrayContaining([
      expect.objectContaining({ artifactId: "response", code: "internal_note", ruleId: "secret-marker" }),
    ]) });
    expect(prior.status).toBe(1);
  } else {
    expect(audienceCheck).toMatchObject({ status: "reviewable", findings: [] });
    expect(prior.status).toBe(0);
  }
  const plan = {
    schema: "retained-clarification-plan/v1", round: "First correction", questionId: "rfi-1",
    decisionIds: reviewedStages.map((s) => s.recordId), stages: reviewedStages,
    modelDigest: hash(snapshot), audience: "submission", reviewedPreflightDigest: audienceCheck.digest,
  };
  const files = names.map((stage) => `${stage}=${at(`retained-${stage}.pdf`)}`);
  const writePlan = async (target: unknown) => {
    const contents = JSON.stringify(target);
    await writeFile(at("review.json"), contents);
    return hash(contents);
  };
  const planDigest = await writePlan(plan);
  const args = (pin: string, chosen: readonly string[] = files, rulePath = at("rules.json")) => [
    "clarification-evidence", at("review.json"), ...chosen, "--model", at("native.model.json"),
    "--rules", rulePath, "--plan-digest", pin, "--json",
  ];
  return { at, dir, files, args, writePlan, plan, planDigest, snapshot, saved, parts };
}

function invoke(args: readonly string[]) {
  const result = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"), ...args], { encoding: "utf8", timeout: 45_000 });
  expect(result.error).toBeUndefined();
  return result;
}
it("reopens all four retained sources in a fresh CLI process, keeping both disagreeing records and making no writes", async () => {
  const f = await fixture();
  const before = (await readdir(f.dir)).sort();
  const original = new Map(await Promise.all(before.map(async (name) => [name, hash(await readFile(f.at(name)))] as const)));
  const result = invoke(f.args(f.planDigest));
  if (result.status !== 0) throw new Error(result.stderr);
  const receipt = JSON.parse(result.stdout);
  expect(receipt).toMatchObject({
    status: "verified_not_delivered", signatures: "not_checked", audience: "submission",
    modelId: f.saved.modelId, modelRevision: f.saved.revision, modelDigest: f.plan.modelDigest, planDigest: f.planDigest,
    stages: f.plan.stages.map((s, i) => ({ stage: s.stage, recordId: s.recordId, digest: s.anchor.digest, page: i === 3 ? 2 : 1 })),
    differences: [{ leftId: "filing-decision", rightId: "response-decision", kind: "disagreement" }],
    claims: expect.arrayContaining([expect.objectContaining({ id: "filing-decision", status: "anchored" }),
      expect.objectContaining({ id: "response-decision", status: "anchored" })]),
  });
  expect(result.stdout + result.stderr).not.toMatch(/SYNTHETIC-NOT-FOR-OUTPUT|retained-.*\.pdf|Not an access grant/);
  expect((await readdir(f.dir)).sort()).toEqual(before);
  for (const name of before) expect(hash(await readFile(f.at(name)))).toBe(original.get(name));
}, 150_000);

it("fails closed on a changed plan, stale model, extra source, altered bytes, wrong page, out-of-range pin and changed audience/policy", async () => {
  const f = await fixture();
  const readPaths: string[] = [];
  const read = async (file: string) => {
    readPaths.push(file);
    try { return new Uint8Array(await readFile(file)); } catch { return null; }
  };
  const run = async (args: readonly string[], match: RegExp, noPdfs = false, parseNative = false) => {
    if (parseNative) {
      const result = invoke(args);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(match);
      expect(result.stderr).not.toMatch(/SYNTHETIC-NOT-FOR-OUTPUT|retained-.*\.pdf/);
      expect(result.stdout).toBe("");
      return;
    }
    readPaths.length = 0;
    const stdout = jest.fn(), stderr = jest.fn(), writeFile = jest.fn();
    const io: MutinyIo = { repoRoot: resolve("."), readFileIfExists: read, readFile: async (file) => (await read(file))!, stdout, stderr, writeFile };
    expect(await runMutiny(args, io)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(match));
    expect(stderr).not.toHaveBeenCalledWith(expect.stringMatching(/SYNTHETIC-NOT-FOR-OUTPUT|retained-.*\.pdf/));
    expect(stdout).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    if (noPdfs) expect(readPaths.some((path) => path.endsWith(".pdf"))).toBe(false);
  };
  await f.writePlan({ ...f.plan, audience: "owner" });
  await run(f.args(f.planDigest), /previously reviewed digest/, true);
  await f.writePlan(f.plan);
  await writeFile(f.at("native.model.json"), f.snapshot + " ");
  await run(f.args(f.planDigest), /model bytes do not match/, true);
  await writeFile(f.at("native.model.json"), f.snapshot);
  await run(f.args(f.planDigest, [...f.files.slice(0, 3), `unselected=${f.at("secret.pdf")}`]), /no extras/, true);

  const alternatePage = (page: number) => ({
    ...f.plan, stages: f.plan.stages.map((s) => s.stage === "revised_drawing" ? { ...s, anchor: pagePin(s.anchor.assetRef, s.anchor.digest, page) } : s),
  });
  await run(f.args(await f.writePlan(alternatePage(1))), /unambiguous direct pin/, true);
  await run(f.args(await f.writePlan(alternatePage(3))), /does not contain the exact recorded page/, false, true);
  await run(f.args(await f.writePlan({ ...f.plan, audience: "owner" })), /do not match a reviewable prior audience receipt/, false, true);
  await f.writePlan(f.plan);
  await writeFile(f.at("other-rules.json"), "[]");
  await run(f.args(f.planDigest, f.files, f.at("other-rules.json")), /do not match a reviewable prior audience receipt/, false, true);
  await writeFile(f.at("retained-response.pdf"), await makePdf("Same file name but entirely different bytes"));
  await run(f.args(f.planDigest), /no longer has the exact bytes/);
}, 150_000);

it("does not promote a blocked preflight to approval even when its digest, exact bytes and saved pages match", async () => {
  const f = await fixture(true);
  const result = invoke(f.args(f.planDigest));
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/do not match a reviewable prior audience receipt/);
  expect(result.stderr).not.toContain("SYNTHETIC-NOT-FOR-OUTPUT");
}, 90_000);