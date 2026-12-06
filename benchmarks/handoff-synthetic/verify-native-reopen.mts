// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { applyChangeset, asRevision, audienceWithheld, canonicalBytes, DEFAULT_SETTINGS, payloadDigest, planCommit, withUpgradePolicy,
  type AudienceRule, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { drawings } from "@permitzip/bim-mcp-packs";
import { captureSnapshot, nodeNoteFonts, renderDrawingSet } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import type { FrozenDisciplineHandoff } from "../../packages/bim-cli/src/frozen-discipline-handoff";
import { pdfLines } from "../../packages/bim-mcp-packs/src/support/cut-sheet/pdf-lines";

// Synthetic-only canaries. Work files with the policy and rejected input are never in the candidate package.
const legacy = "VIOLET LANTERN TOKEN";
const scoped = "BLUE PAPERBOAT TOKEN";
const cost = "COPPER COMET TEST RATE";
const projectId = "synthetic-discipline-handoff-witness";
const projectName = "Synthetic Coordination Project";
const stamp = "2026-12-06T00:00:00.000Z";
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const dir = await mkdtemp(join(tmpdir(), "mutiny-native-handoff-"));
const workDir = join(dir, "work-only");
const staging = join(dir, "selected");
const reopened = join(dir, "reopened");
await Promise.all([mkdir(workDir), mkdir(staging)]);
const cli = fileURLToPath(new URL("../../packages/bim-cli/bin/mutiny.mjs", import.meta.url));
const file = (folder: string, name: string, data: Uint8Array | string) => writeFile(join(folder, name), data, { flag: "wx" });
const features = new Set(serverProtocol().features);
installFirstPartyAddOns();
const pt = (x: number, y: number) => ({ x, y });
const text = (itemId: string, ownerId: string, value: string): Command => ({ type: "create_text_note", itemId, ownerId,
  at: pt(60, 120), width: 140, paragraphs: [{ runs: [{ text: value }] }] });
const commands: Command[] = [{ type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 }];
const selections = [
  { id: "architecture", sheet: "A-901", key: "architecture-sheet", title: "Architecture witness", word: "Architecture datum checked", offset: 0 },
  { id: "structure", sheet: "S-902", key: "structure-sheet", title: "Structure witness", word: "Structure datum checked", offset: 9000 },
] as const;
for (const spec of selections) {
  const viewId = `${spec.id}-drawing`;
  commands.push({ type: "create_element", kind: "wall", elementId: `${spec.id}-wall`, levelId: "ground",
    placement: { kind: "line", start: pt(spec.offset, 0), end: pt(spec.offset + 5000, 0) }, size: { thicknessMm: 180, heightMm: 2600 } },
  { type: "create_view", viewId, name: spec.title, viewType: "floor_plan", crop: { min: pt(spec.offset - 1000, -1800), max: pt(spec.offset + 6000, 1900) },
    props: { level: "Ground", discipline: spec.id, scale: 50 } },
  { type: "create_sheet", sheetId: spec.key, number: spec.sheet, name: spec.title, discipline: spec.id },
  { type: "place_viewport", viewportId: `${spec.key}-viewport`, sheetId: spec.key, viewId, center: pt(280, 250) },
  text(`${spec.id}-public-note`, spec.key, spec.word));
}
commands.push(
  { type: "create_sheet", sheetId: "internal-cost-sheet", number: "I-900", name: "Internal synthetic worksheet", discipline: "architecture" },
  text("estimating-note", "internal-cost-sheet", `Private cost: ${cost}`),
  { type: "record_determination", determinationId: "fixture-project-note", subject: { kind: "model" }, key: "synthetic_drawings_coordination", value: "witness_only",
    reasoning: "Synthetic coordination test model only.", publicNote: "Shareable fixture coordination reason", privateNote: legacy,
    privateNotes: [{ partyId: "fixture-estimators", text: scoped }], decidedBy: "Synthetic reviewer", decidedAt: stamp,
    confidence: "high", status: "recorded" },
);
let model: ModelState = { modelId: projectId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const history: Changeset[] = [];
function apply(command: Command) {
  const result = withUpgradePolicy((feature) => features.has(feature), () => planCommit(model, [], {
    actor: { id: "synthetic-c5-reviewer", name: "Synthetic reviewer", kind: "human" }, baseRevision: model.revision,
    idempotencyKey: `native-handoff-${history.length}`, command,
  }, () => stamp, history));
  if (!result.ok) throw new Error(result.error.message);
  history.push(result.changeset);
  model = applyChangeset(model, result.changeset);
}
for (const command of commands) apply(command);
const savedFingerprint = sha(JSON.stringify(model));
const beforeRecord = model.elements["fixture-project-note"];
assert.ok(beforeRecord?.kind === "determination");
assert.equal(beforeRecord.determination.privateNote, legacy);
assert.equal(beforeRecord.determination.privateNotes?.[0]?.text, scoped);
assert.deepEqual(audienceWithheld(model), { records: 1, notes: 2 });
const captured = await captureSnapshot(workDir, model);
const snapshotText = await readFile(captured.file, "utf8");
assert.equal(sha(snapshotText), captured.sha256);
assert.equal(sha(JSON.stringify(model)), savedFingerprint);
const projected = JSON.parse(snapshotText) as ModelState;
assert.equal(projected.modelId, model.modelId);
assert.equal(projected.revision, model.revision);
assert.deepEqual(Object.keys(projected.elements).sort(), Object.keys(model.elements).sort());
const projectedRecord = projected.elements["fixture-project-note"];
assert.ok(projectedRecord?.kind === "determination");
assert.equal(projectedRecord.determination.publicNote, "Shareable fixture coordination reason");
for (const marker of [legacy, scoped, "privateNote"]) assert.ok(!snapshotText.includes(marker));
assert.ok(snapshotText.includes(cost), "The unrelated cost sheet must really be present; privacy projection is not a cost scrubber.");
const render = (snapshot: ModelState, digest: string, sheets: readonly string[]) => renderDrawingSet(snapshot, { projectName, title: "Native discipline package witness",
  renderer: "synthetic-handoff-witness", snapshotSha256: digest, noteFonts: nodeNoteFonts(), sheets });
const selected = await render(projected, captured.sha256, selections.map((spec) => spec.sheet));
assert.deepEqual(selected.sheets.map(({ number, views }) => [number, views]), selections.map((spec) => [spec.sheet, [spec.title]]));
assert.equal((await PDFDocument.load(selected.pdf.bytes)).getPageCount(), 2);
const policy: AudienceRule[] = [
  { id: "legacy-note-flag", category: "internal_note", phrase: legacy, audiences: ["submission"] },
  { id: "scoped-note-flag", category: "internal_note", phrase: scoped, audiences: ["submission"] },
  { id: "cost-flag", category: "private_price", phrase: cost, audiences: ["submission"] },
];
await file(workDir, "audience-rules.json", canonicalBytes(policy));
const review = (id: string, bytes: Uint8Array) => drawings.preflightAudiencePackage({ audience: "submission", rules: policy,
  files: [{ id, kind: "pdf", sha256: payloadDigest(bytes), bytes }] });
function pageDigest(doc: PDFDocument) {
  const contents = doc.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => doc.context.lookup(entry)) : [contents];
  assert.ok(streams.length > 0);
  const hash = createHash("sha256");
  for (const stream of streams) {
    assert.ok(stream instanceof PDFRawStream);
    hash.update(decodePDFRawStream(stream).decode());
  }
  return hash.digest("hex");
}
// Fixture-only preparation before review. No existing product PDF is changed or policy bypassed.
async function prepareFreshCandidate(bytes: Uint8Array) {
  const original = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(original.getPageCount(), 1);
  const fresh = await PDFDocument.create();
  const [copy] = await fresh.copyPages(original, [0]);
  fresh.addPage(copy!);
  const prepared = await fresh.save();
  const reopened = await PDFDocument.load(prepared, { updateMetadata: false });
  assert.equal(reopened.getPageCount(), 1);
  assert.equal(pageDigest(reopened), pageDigest(original), "The selected native page vector streams must stay exact");
  assert.notEqual(payloadDigest(prepared), payloadDigest(bytes));
  return prepared;
}
const disciplines: FrozenDisciplineHandoff["disciplines"] = [];
const nativeOriginals: { id: string; digest: string; metadataFindings: string[]; vectorSha256: string }[] = [];
for (const [i, entry] of selected.sheetPdfs.entries()) {
  const spec = selections[i]!;
  assert.equal(entry.number, spec.sheet);
  assert.equal(entry.sheetId, spec.key);
  const originalScan = await review(spec.sheet, entry.bytes);
  assert.equal(originalScan.status, "blocked");
  const metadataFindings = originalScan.findings.map(({ code, at }) => [code, at]).sort((a, b) => a[1]!.localeCompare(b[1]!));
  assert.deepEqual(metadataFindings, [["unreviewed_metadata", "PDF document information /Keywords"], ["unreviewed_metadata", "PDF document information /Subject"]]);
  await file(workDir, `${spec.sheet}-untouched-native.pdf`, entry.bytes);
  nativeOriginals.push({ id: spec.sheet, digest: payloadDigest(entry.bytes), metadataFindings: metadataFindings.map((row) => row[1]!),
    vectorSha256: pageDigest(await PDFDocument.load(entry.bytes, { updateMetadata: false })) });
  await file(staging, `${spec.sheet}.pdf`, await prepareFreshCandidate(entry.bytes));
  const written = await readFile(join(staging, `${spec.sheet}.pdf`));
  assert.equal((await PDFDocument.load(written)).getPageCount(), 1);
  const visible = (await pdfLines(written)).lines.map((l) => l.text).join(" ");
  assert.ok(visible.includes(spec.word));
  for (const marker of [legacy, scoped, cost]) assert.ok(!visible.includes(marker));
  const verified = await review(spec.sheet, written);
  assert.equal(verified.status, "reviewable", JSON.stringify(verified.findings));
  disciplines.push({ id: spec.id, reviewedPreflightDigest: verified.digest, pdfs: [{ id: spec.sheet, sha256: payloadDigest(written) }] });
}
const manifest: FrozenDisciplineHandoff = { schema: "frozen-discipline-handoff/v1", audience: "submission", disciplines };
const manifestBytes = canonicalBytes(manifest);
const reviewedPin = payloadDigest(manifestBytes);
await file(workDir, "fixture-review-pin.txt", reviewedPin);
await file(staging, "manifest.json", manifestBytes);
await rename(staging, reopened);

function verify(manifestPath: string, pin: string, last = "S-902.pdf") {
  const result = spawnSync(process.execPath, [cli, "handoff", "verify", manifestPath, "--approval", pin,
    "--rules", join(workDir, "audience-rules.json"), "A-901", "A-901.pdf", "S-902", last, "--json"],
  { cwd: reopened, encoding: "utf8", timeout: 90_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.error) throw result.error;
  return result;
}
const success = verify("manifest.json", (await readFile(join(workDir, "fixture-review-pin.txt"), "utf8")).trim());
assert.equal(success.status, 0, success.stderr);
const { digest, ...receipt } = JSON.parse(success.stdout);
assert.equal(digest, payloadDigest(canonicalBytes(receipt)));
assert.equal(receipt.manifestDigest, reviewedPin);
assert.equal(receipt.status, "verified_not_delivered");
assert.equal(receipt.audience, "submission");
assert.deepEqual(receipt.disciplines, disciplines);

await file(workDir, "changed-audience.json", canonicalBytes({ ...manifest, audience: "owner" }));
const staleAudience = verify(join(workDir, "changed-audience.json"), reviewedPin);
assert.notEqual(staleAudience.status, 0);
assert.match(staleAudience.stderr, /manifest bytes do not match/);
const originalRevision = model.revision;
apply(text("later-public-note", "structure-sheet", "Changed after the synthetic review"));
const later = await captureSnapshot(workDir, model);
const laterSnapshot = JSON.parse(await readFile(later.file, "utf8")) as ModelState;
assert.equal(laterSnapshot.revision, originalRevision + 1);
const laterPdf = (await render(laterSnapshot, later.sha256, ["S-902"])).sheetPdfs[0]!;
await file(workDir, "newer-native-S-902.pdf", await prepareFreshCandidate(laterPdf.bytes));
const staleRevision = verify("manifest.json", reviewedPin, join(workDir, "newer-native-S-902.pdf"));
assert.notEqual(staleRevision.status, 0);
assert.match(staleRevision.stderr, /differs from the frozen source/);

const internal = (await render(projected, captured.sha256, ["I-900"])).sheetPdfs[0]!;
const internalCandidate = await prepareFreshCandidate(internal.bytes);
const internalScan = await review("S-902", internalCandidate);
assert.equal(internalScan.status, "blocked");
assert.ok(internalScan.findings.some((finding) => finding.code === "private_price"));
const internalText = (await pdfLines(internalCandidate)).lines.map((l) => l.text).join(" ");
assert.ok(internalText.includes(cost));
await file(workDir, "internal-native-control.pdf", internalCandidate);
const wrongInventory = { ...manifest, disciplines: [disciplines[0], { id: "structure", reviewedPreflightDigest: internalScan.digest,
  pdfs: [{ id: "S-902", sha256: payloadDigest(internalCandidate) }] }] };
const wrongBytes = canonicalBytes(wrongInventory);
await file(workDir, "internal-control-manifest.json", wrongBytes);
const internalRefused = verify(join(workDir, "internal-control-manifest.json"), payloadDigest(wrongBytes), join(workDir, "internal-native-control.pdf"));
assert.notEqual(internalRefused.status, 0);
assert.match(internalRefused.stderr, /private_price/);
for (const result of [staleAudience, staleRevision, internalRefused]) assert.equal(result.stdout, "");
for (const marker of [legacy, scoped, cost]) assert.ok(![success.stdout, staleAudience.stderr, staleRevision.stderr, internalRefused.stderr].some((s) => s.includes(marker)));
assert.deepEqual((await readdir(reopened)).sort(), ["A-901.pdf", "S-902.pdf", "manifest.json"]);
assert.equal(payloadDigest(await readFile(join(reopened, "manifest.json"))), reviewedPin);
for (const row of disciplines) for (const pdf of row.pdfs) assert.equal(payloadDigest(await readFile(join(reopened, `${pdf.id}.pdf`))), pdf.sha256);
await file(workDir, "verification-receipt.json", success.stdout);
console.log(JSON.stringify({ kind: "synthetic-native-handoff-reopen", directory: reopened, successfulReceipt: join(workDir, "verification-receipt.json"),
  model: { id: projected.modelId, revision: projected.revision, snapshotSha256: captured.sha256 }, approvedManifestDigest: reviewedPin,
  status: receipt.status, audience: receipt.audience, disciplines, nativeOriginals, controls: { twoNotesWithheld: true, internalCostRefused: true,
    changedAudienceRefused: true, laterRevisionPdfRefused: true, onlySelectedOutputs: true },
  notEvaluated: ["authorization", "identity", "delivery", "issued_drawing_status", "arbitrary_secret_discovery"] }, null, 2));
