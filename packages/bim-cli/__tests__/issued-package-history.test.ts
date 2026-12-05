/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  acceptDrawingCoordinates, asElementId, asRevision, buildRevisionIssueIndex, canonicalBytes, DEFAULT_SETTINGS, drawingSiteAlignment,
  intakeDrawing, payloadDigest, planCommit, siteOf, withUpgradePolicy,
  type Command, type DrawingCoordinateSetup, type IssuedPackageScope, type ModelState, type Sheet,
} from "@permitzip/bim-kernel";
import { readAcceptedDrawingIssueBasis } from "../src/cad-coordination";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mutiny-issued-history-"));
  const at = (...path: string[]) => join(root, ...path);
  const put = async (path: string, value: unknown) => writeFile(at(path), JSON.stringify(value));
  const archive = at("history");
  await mkdir(archive);
  const reviewers = await Promise.all(["author", "reviewer", "issuer"].map(async (id) => {
    const pair = generateKeyPairSync("ed25519");
    await writeFile(at(`${id}.pem`), pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return { id, name: `Synthetic ${id}`, disciplines: ["mechanical"], publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }) };
  }));
  const roster = { schema: "local-coordination-trust/v1", reviewers };
  await put("roster.json", roster);
  await put("no-issuer.json", { ...roster, reviewers: reviewers.filter((row) => row.id !== "issuer") });
  const trust = ["--trust", at("roster.json")];
  const call = async (...argv: string[]) => {
    let stdout = "", stderr = "";
    const io: MutinyIo = {
      repoRoot: resolve(__dirname, "../../.."),
      readFile, async readFileIfExists(file) { try { return await readFile(file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      } }, writeFile,
      stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
    };
    const code = await runMutiny(argv, io);
    return { code, stderr, output: stdout ? JSON.parse(stdout) : null };
  };
  const history = (action: string, path: string, ...args: string[]) => call("handoff", "history", action, path, ...trust, ...args);
  const originalProof = async (pdf: string, p: string, revision: string) => {
    const bytes = await readFile(at(pdf));
    const path = at(`${p}-original-request.json`);
    await put(`${p}-original-request.json`, { projectId: "synthetic-project", modelId: "history-fixture", documentId: "review-pdf",
      revision, discipline: "mechanical", scope: `Selected drawing sheet only at ${revision}`, original: { digest: payloadDigest(bytes), bytes: bytes.length },
      originalFile: pdf });
    const packet = at(`${p}-packet`), review = at(`${p}-report`), author = at(`${p}-author.json`), verifier = at(`${p}-verifier.json`);
    const plan = await call("verification", "prepare", path, "--out", packet);
    expect(plan.code).toBe(0);
    const originalReceipt = String(plan.output.receipt);
    const exact = ["--receipt", originalReceipt, ...trust];
    expect((await call("verification", "author", packet, ...exact, "--signer", "author", "--key", at("author.pem"), "--out", author)).code).toBe(0);
    const reportBytes = Buffer.from(`Synthetic reviewer report for ${revision}`);
    await writeFile(at(`${p}-review.txt`), reportBytes);
    const reportPlan = await call("verification", "report", packet, ...exact, "--author", author, "--reviewer", "reviewer",
      "--report", at(`${p}-review.txt`), "--report-digest", payloadDigest(reportBytes), "--out", review);
    expect(reportPlan.code).toBe(0);
    const reportReceipt = String(reportPlan.output.reportReceipt);
    expect((await call("verification", "verify", packet, ...exact, "--author", author, "--review", review, "--report-receipt", reportReceipt,
      "--signer", "reviewer", "--key", at("reviewer.pem"), "--out", verifier)).code).toBe(0);
    return { packet, review, author, verifier, originalReceipt, reportReceipt };
  };
  const release = async (revision: number) => {
    const rev = `R${revision}`;
    const sheet: Sheet = { id: asElementId("sheet"), kind: "sheet", number: "M-101", title: `Synthetic design ${rev}`, version: revision, authoredRev: {},
      viewIds: [], partition: { level: "L1", zone: "documents", discipline: "general" } };
    const model: ModelState = { modelId: "history-fixture", revision: asRevision(revision), settings: DEFAULT_SETTINGS, connections: [], elements: { sheet } };
    await put("current-model.json", model);
    const source = Buffer.from(`Synthetic drawing source at ${rev}`);
    await writeFile(at("current-source.txt"), source);
    await put("handoff-request.json", { name: `Synthetic release ${rev}`, discipline: "mechanical", model: "current-model.json",
      sheets: ["M-101"], sources: [{ key: "drawing-pin", name: "Synthetic CAD note", revision: rev,
        discipline: "mechanical", classification: "coordination", file: "current-source.txt" }],
      references: [{ key: "drawing-pin", revision: rev, digest: payloadDigest(source), page: 1 }] });
    const packet = await call("handoff", "prepare", at("handoff-request.json"), "--out", at(`${rev}-review`));
    expect(packet.code).toBe(0);
    const packageReceipt = String(packet.output.receipt);
    expect((await call("handoff", "approve", at(`${rev}-review`), "--receipt", packageReceipt, ...trust,
      "--signer", "reviewer", "--key", at("reviewer.pem"), "--out", at(`${rev}-approval.json`))).code).toBe(0);
    const folder = `${rev}-released`;
    const released = await call("handoff", "release", at("handoff-request.json"), "--review", at(`${rev}-review`), "--receipt", packageReceipt,
      ...trust, "--approval", at(`${rev}-approval.json`), "--out", at(folder));
    expect(released.code).toBe(0);
    const original = await originalProof(`${folder}/handoff.pdf`, rev, rev);
    return { revision: rev, source, paths: { handoff: at(folder), packageReceipt, ...original } };
  };
  const scope = (issueName: string, supersedes?: IssuedPackageScope["supersedes"]): IssuedPackageScope => ({
    issueName, series: "synthetic-design", issuer: "issuer",
    distribution: { purpose: "Synthetic internal review record", recipientGroups: ["Project reviewers"] },
    ...(supersedes ? { supersedes } : {}),
  });
  return { at, archive, put, history, call, release, originalProof, trust, scope };
}

it("pins two native issued packages, verifies signers and reopens the older bytes without the current model or source", async () => {
  const f = await fixture();
  const first = await f.release(1);
  const request = f.at("issue.json");
  await f.put("issue.json", { scope: f.scope("Issue one"), ...first.paths });
  const plan = () => f.history("preview", request, "--archive", f.archive);
  const record = (digest: string) => f.history("record", request, "--archive", f.archive, "--receipt", digest, "--key", f.at("issuer.pem"));
  const open = (slot: string, receipt: string) => f.history("open", f.archive, "--slot", slot, "--receipt", receipt);
  const preview = await plan();
  expect(preview).toMatchObject({ code: 0, output: { status: "review_only", index: {
    slot: "0001", approvals: { handoffReviewer: "reviewer", originalAuthor: "author", independentVerifier: "reviewer" },
    modelRevision: 1, sources: [{ key: "drawing-pin", revision: "R1", page: 1 }],
    scope: { issueName: "Issue one", distribution: { recipientGroups: ["Project reviewers"] } },
  } } });
  expect(await readdir(f.archive)).toEqual([]);
  await f.put("issue.json", { scope: { ...f.scope("Issue one"), distribution: { purpose: "Coordination", recipientGroups: ["Project group", "project group"] } }, ...first.paths });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/distribution group once/) });
  await f.put("issue.json", { scope: { ...f.scope("Issue one"), distribution: { purpose: "Another purpose", recipientGroups: ["Different group"] } }, ...first.paths });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/scope.*changed/) });
  expect(await readdir(f.archive)).toEqual([]);
  await f.put("issue.json", { scope: f.scope("Issue one"), ...first.paths });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 0, output: { slot: "0001", distributed: false } });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 1 });
  const oldPdf = await readFile(f.at("history", "0001", "handoff", "handoff.pdf"));
  const oldIndex = await readFile(f.at("history", "0001", "index.json"));
  expect(oldPdf).toEqual(await readFile(f.at("R1-released", "handoff.pdf")));
  expect(oldPdf).toEqual(await readFile(f.at("history", "0001", "verification", "packet", "original.bin")));

  const next = await f.release(2);
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: `sha256:${"f".repeat(64)}` }), ...next.paths });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/exact highest slot/) });
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: preview.output.receipt }), ...next.paths,
    packet: first.paths.packet, originalReceipt: first.paths.originalReceipt, author: first.paths.author, review: first.paths.review,
    verifier: first.paths.verifier, reportReceipt: first.paths.reportReceipt });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/exact handoff PDF/) });
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: preview.output.receipt }), ...next.paths });
  const successor = await plan();
  expect(successor).toMatchObject({ code: 0, output: { status: "review_only", index: { slot: "0002", modelRevision: 2 } } });
  const writes = await Promise.all([record(successor.output.receipt), record(successor.output.receipt)]);
  expect(writes.map(({ code }) => code).sort()).toEqual([0, 1]);
  expect((await readFile(f.at("history", "0001", "index.json")))).toEqual(oldIndex);
  expect((await readFile(f.at("history", "0001", "handoff", "handoff.pdf")))).toEqual(oldPdf);
  expect(await readdir(f.archive)).toEqual(["0001", "0002"]);

  await writeFile(f.at("current-model.json"), "not a model");
  await writeFile(f.at("current-source.txt"), "not the cited source");
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 0, output: { status: "archived_issue_verified",
    index: { original: { revision: "R1" }, sources: [{ digest: payloadDigest(first.source) }], approvals: { originalScope: "Selected drawing sheet only at R1" } },
    supersededBy: { slot: "0002", receipt: successor.output.receipt }, successorCheck: "signed_successor",
  } });
  expect(await open("0002", successor.output.receipt)).toMatchObject({ code: 0, output: { index: { original: { revision: "R2" } }, supersededBy: null } });
  expect(await f.history("list", f.archive)).toMatchObject({ code: 0, output: { status: "index_signatures_checked",
    issues: [{ slot: "0001", supersededBy: { slot: "0002" } }, { slot: "0002", supersededBy: null }],
  } });
  expect(await f.call("handoff", "history", "open", f.archive, "--trust", f.at("no-issuer.json"), "--slot", "0001", "--receipt", preview.output.receipt))
    .toMatchObject({ code: 1, stderr: expect.stringMatching(/issuer/) });
  expect(await open("0002", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/selected issue index/) });
  expect(await open("../0001", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/four-digit issue slot/) });
  // Only a member of the requested issue can invalidate that issue's exact bytes.
  const nextPage = await readFile(f.at("history", "0002", "handoff", "page-1.pdf"));
  await writeFile(f.at("history", "0002", "handoff", "page-1.pdf"), oldPdf);
  expect(await open("0002", successor.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/doesn't match|no longer matches/) });
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 0 });
  // The externally retained receipt detects edits to the archived scope itself.
  const index = JSON.parse(oldIndex.toString("utf8"));
  index.scope.distribution.recipientGroups = ["Changed recipients"];
  const changed = canonicalBytes(index);
  await writeFile(f.at("history", "0001", "index.json"), changed);
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/selected issue index/) });
  expect(await open("0001", payloadDigest(changed))).toMatchObject({ code: 1, stderr: expect.stringMatching(/does not verify for this issuer/) });
  await writeFile(f.at("history", "0001", "index.json"), oldIndex);
  await writeFile(f.at("history", "0002", "handoff", "page-1.pdf"), nextPage);
  expect((await PDFDocument.load(oldPdf)).getPageCount()).toBe(1);
}, 60_000);

it("takes accepted native drawing changes through exact sheet scope, signing and historic readback", async () => {
  const f = await fixture();
  const expectOk = async (...argv: string[]) => {
    const result = await f.call(...argv);
    if (result.code !== 0) throw new Error(`${argv.slice(0, 3).join(" ")}: ${result.stderr}`);
    return result.output;
  };
  const local = f.at("drawing-review.cad.json");
  const cad = (action: string, ...args: string[]) => expectOk("cad", "coord", action, local, ...args, "--json");
  const currentModel = f.at("current-issued.model.json");
  const at = "2026-01-02T10:00:00Z";
  const frame = { modelId: "history-fixture", levelId: "L1" };
  const point = (x: number, y: number, z = 0) => ({ x, y, z });
  let model: ModelState = { modelId: frame.modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Synthetic Level One", elevationMm: 0 },
    { type: "create_element", elementId: "review-wall", kind: "wall", levelId: "L1",
      placement: { kind: "line", start: { x: 100, y: 40 }, end: { x: 800, y: 40 } }, size: { thicknessMm: 20 } },
    { type: "create_sheet", sheetId: "changed-sheet", number: "M-211", name: "Changed sheet issue" },
    { type: "create_sheet", sheetId: "separate-sheet", number: "M-299", name: "Independent unissued drawing" },
    { type: "create_view", viewId: "linked-plan", name: "Reviewed mechanical plan", viewType: "floor_plan",
      props: { level: "L1", scale: 48, linkedElementIds: ["review-wall"] } },
    { type: "place_viewport", viewportId: "linked-viewport", sheetId: "changed-sheet", viewId: "linked-plan", center: { x: 350, y: 250 } },
  ];
  for (const [i, command] of commands.entries()) {
    const commit = withUpgradePolicy(() => true, () => planCommit(model, [], { command, baseRevision: model.revision,
      idempotencyKey: `revision-issue-test-${i}`, actor: { id: "local", name: "Synthetic local reviewer", kind: "human" } }, () => at));
    if (!commit.ok) throw new Error(commit.error.message);
    model = commit.model;
  }
  const baseline = f.at("before.model.json");
  await writeFile(baseline, modelFileText(model));
  const setup: DrawingCoordinateSetup = { frame, sourceUnit: "mm", sourceOrigin: point(0, 0), modelOriginMm: point(0, 0), rotationDeg: 0,
    site: drawingSiteAlignment(siteOf(model), "Synthetic review datum"), tolerance: { value: 1, unit: "mm" },
    controlPoints: [{ id: "A", source: point(0, 0), expectedSharedMm: { eastWest: 0, northSouth: 0, elevation: 0 } },
      { id: "B", source: point(1000, 0), expectedSharedMm: { eastWest: 1000, northSouth: 0, elevation: 0 } },
      { id: "C", source: point(0, 1000), expectedSharedMm: { eastWest: 0, northSouth: 1000, elevation: 0 } }] };
  const drawing = async (revision: string, mainY: number, strayY: number) => {
    const source = { key: "coordinated-studio", revision, name: "Synthetic author plan", status: "current", discipline: "mechanical" } as const;
    const bytes = Buffer.from([0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
      0, "LINE", 5, "17", 8, "FRAME", 10, 0, 20, mainY, 11, 1000, 21, mainY,
      0, "LINE", 5, "24", 8, "CONTEXT", 10, 2000, 20, strayY, 11, 2900, 21, strayY, 0, "ENDSEC", 0, "EOF", ""].join("\n"));
    const dxf = f.at(`${revision}.dxf`);
    const receipt = await intakeDrawing({ source: { ...source, format: "dxf" }, bytes }, { async savePinnedDrawing() {} });
    await writeFile(dxf, bytes);
    await f.put(`${revision}-dxf-receipt.json`, receipt);
    await f.put(`${revision}-dxf-coordinates.json`, acceptDrawingCoordinates(receipt, setup, "local"));
    const doc = await PDFDocument.create();
    doc.addPage([1100, 1100]).drawLine({ start: { x: 0, y: mainY }, end: { x: 1000, y: mainY } });
    const pdfBytes = Buffer.from(await doc.save());
    const pdf = f.at(`${revision}.pdf`);
    const pdfReceipt = await intakeDrawing({ source: { ...source, format: "pdf" }, bytes: pdfBytes, page: 1,
      async readPdfPage() { return [[0, mainY, 1000, mainY]]; } }, { async savePinnedDrawing() {} });
    await writeFile(pdf, pdfBytes);
    await f.put(`${revision}-pdf-receipt.json`, { receipt: pdfReceipt, bytes: pdfBytes.toString("base64"), references: [] });
    await f.put(`${revision}-pdf-coordinates.json`, acceptDrawingCoordinates(pdfReceipt, { ...setup, sourceUnit: "pdf-point", realPerPaper: 72 / 25.4 }, "local"));
    return { dxf, pdf, bytes, pdfBytes, source, flags: ["--receipt", f.at(`${revision}-dxf-receipt.json`), "--coordinates", f.at(`${revision}-dxf-coordinates.json`),
      "--bytes", dxf, "--pdf-drawing", f.at(`${revision}-pdf-receipt.json`), "--pdf-coordinates", f.at(`${revision}-pdf-coordinates.json`)] };
  };
  const r1 = await drawing("R01", 0, 0), r2 = await drawing("R02", 45, 70), r3 = await drawing("R03", 80, 95);
  const targets = f.at("targets.json");
  await f.put("targets.json", [{ elementId: "review-wall", role: "installation", envelope: { min: point(100, -20, -1), max: point(800, 150, 300) } }]);
  await cad("init", "--model", baseline, ...r1.flags, "--underlay", "r01-dxf", "--pdf-underlay", "r01-pdf");
  const request = f.at("revision-issue.json");
  const prepare = (name: string) => f.call("handoff", "prepare", request, "--out", f.at(name));
  const issue = async (prior: typeof r1, next: typeof r1, predecessor?: IssuedPackageScope["supersedes"]) => {
    const tag = next.source.revision;
    const review = await cad("review", ...next.flags, "--grid-mm", "0.001", "--targets", targets);
    await cad("replace", "--accept", review.approvalId, "--by", "local", "--note", "This private working note stays in the coordination project.",
      "--underlay", `${tag}-dxf`, "--pdf-underlay", `${tag}-pdf`);
    await cad("model", "--out", f.at(`${tag}-model.json`));
    await writeFile(currentModel, await readFile(f.at(`${tag}-model.json`)));
    const dispositions = review.review.changes.map((change: { id: string; impacts: readonly object[] }) => ({
      changeId: change.id, state: change.impacts.length ? "reissue" : "no_sheet_change",
      reason: change.impacts.length ? "Reviewed affected plan and its native target." : "Context line is outside the released sheet scope.",
      sheetIds: change.impacts.length ? ["changed-sheet"] : [],
    }));
    expect(dispositions).toHaveLength(2);
    const spec = { name: `Changed sheets ${tag}`, discipline: "mechanical", model: currentModel, sheets: ["M-211"],
      sources: [{ ...next.source, file: next.dxf, classification: "coordination" }],
      references: [{ key: next.source.key, revision: tag, digest: payloadDigest(next.bytes) }],
      revisionIssue: { project: local, reviewId: review.review.id, primary: { before: prior.dxf, after: next.dxf },
        companion: { before: prior.pdf, after: next.pdf }, dispositions } };
    if (!predecessor) {
      const basis = readAcceptedDrawingIssueBasis(await readFile(local, "utf8"), local, review.review.id);
      const wall = basis.model.elements["review-wall"]!;
      const revisedTarget = { ...basis.model, elements: { ...basis.model.elements, "review-wall": { ...wall, version: wall.version + 1 } } };
      expect(() => buildRevisionIssueIndex(revisedTarget, basis.applied, dispositions, basis.companion)).toThrow(/confirm its exact current record version/iu);
      const confirmed = dispositions.map((entry: typeof dispositions[number]) => entry.sheetIds.length ?
        { ...entry, confirmedImpacts: [{ elementId: wall.id, version: wall.version + 1 }] } : entry);
      expect(buildRevisionIssueIndex(revisedTarget, basis.applied, confirmed, basis.companion).changes).toEqual(expect.arrayContaining([
        expect.objectContaining({ impacts: [{ elementId: wall.id, reviewedVersion: wall.version, currentVersion: wall.version + 1 }] }),
      ]));
      await f.put("revision-issue.json", { ...spec, sheets: ["M-211", "M-299"] });
      expect(await prepare("wrong-selection")).toMatchObject({ code: 1, stderr: expect.stringMatching(/reviewed changed sheet set/) });
      await f.put("revision-issue.json", { ...spec, revisionIssue: { ...spec.revisionIssue, dispositions: dispositions.slice(1) } });
      expect(await prepare("unresolved")).toMatchObject({ code: 1, stderr: expect.stringMatching(/every drawing change/) });
      await f.put("revision-issue.json", { ...spec, revisionIssue: { ...spec.revisionIssue,
        dispositions: dispositions.map((entry: typeof dispositions[number]) => ({ ...entry, state: "no_sheet_change", sheetIds: [] })) } });
      expect(await prepare("omitted-link")).toMatchObject({ code: 1, stderr: expect.stringMatching(/including every authored linked sheet/) });
      await f.put("revision-issue.json", { ...spec, revisionIssue: { ...spec.revisionIssue, companion: { before: next.pdf, after: next.pdf } } });
      expect(await prepare("wrong-original")).toMatchObject({ code: 1, stderr: expect.stringMatching(/original drawing bytes/) });
    }
    await f.put("revision-issue.json", spec);
    const preview = await prepare(`${tag}-issue-review`);
    expect(preview).toMatchObject({ code: 0, output: { status: "review", revisionIssue: {
      reviewId: review.review.id,
      primary: { before: { source: { digest: payloadDigest(prior.bytes) } }, after: { source: { digest: payloadDigest(next.bytes) } } },
      companion: { before: { source: { digest: payloadDigest(prior.pdfBytes) } }, after: { source: { digest: payloadDigest(next.pdfBytes) } } },
      changes: expect.arrayContaining([expect.objectContaining({ linkedSheets: [{ sheetId: "changed-sheet", viewIds: ["linked-plan"], elementIds: ["review-wall"] }] })]),
      sheets: [{ id: "changed-sheet", number: "M-211" }], coverage: "authored_view_links_and_explicit_review",
    } } });
    const previewDir = f.at(`${tag}-issue-review`), releaseDir = f.at(`${tag}-released`), approval = f.at(`${tag}-approval.json`);
    const receipt = String(preview.output.receipt);
    expect(await readdir(previewDir)).toEqual(["handoff.pdf", "manifest.json", "page-1.pdf", "revision-index.json"]);
    await expectOk("handoff", "approve", previewDir, "--receipt", receipt, ...f.trust, "--signer", "reviewer", "--key", f.at("reviewer.pem"), "--out", approval);
    const releaseArgs = ["handoff", "release", request, "--review", previewDir, "--receipt", receipt, ...f.trust, "--approval", approval, "--out"];
    if (!predecessor) {
      await f.put("revision-issue.json", { ...spec, revisionIssue: { ...spec.revisionIssue, dispositions: dispositions.map((item: typeof dispositions[number]) => ({ ...item, reason: "Changed after approval." })) } });
      expect(await f.call(...releaseArgs, f.at("wrong-release"))).toMatchObject({ code: 1, stderr: expect.stringMatching(/dispositions or changed sheet index changed/) });
      await expect(readdir(f.at("wrong-release"))).rejects.toMatchObject({ code: "ENOENT" });
      await f.put("revision-issue.json", spec);
    }
    await expectOk(...releaseArgs, releaseDir);
    const printed = await readFile(f.at(`${tag}-released`, "handoff.pdf"));
    const index = await readFile(f.at(`${tag}-released`, "revision-index.json"));
    expect(printed).toEqual(await readFile(f.at(`${tag}-issue-review`, "handoff.pdf")));
    expect((await PDFDocument.load(printed)).getPageCount()).toBe(1);
    expect(index.toString()).not.toContain("private working note");
    const verification = await f.originalProof(`${tag}-released/handoff.pdf`, tag, tag);
    await f.put("archive-revision.json", { ...verification, scope: f.scope(`Changed drawing issue ${tag}`, predecessor), handoff: releaseDir, packageReceipt: receipt });
    const historyPath = f.at("archive-revision.json");
    const advance = await f.history("preview", historyPath, "--archive", f.archive);
    expect(advance).toMatchObject({ code: 0, output: { index: { revisionIssue: { reviewId: review.review.id } } } });
    const recorded = await f.history("record", historyPath, "--archive", f.archive, "--receipt", advance.output.receipt, "--key", f.at("issuer.pem"));
    expect(recorded).toMatchObject({ code: 0, output: { distributed: false } });
    return { slot: String(recorded.output.slot), receipt: String(recorded.output.receipt), printed, index };
  };
  const original = await issue(r1, r2);
  const oldSigned = await readFile(f.at("history", "0001", "index.json"));
  const updated = await issue(r2, r3, { slot: original.slot, receipt: original.receipt });
  const open = (slot: string, receipt: string) => f.history("open", f.archive, "--slot", slot, "--receipt", receipt);
  await writeFile(currentModel, "Live files are no longer available.");
  await writeFile(r2.dxf, "Superseded source is not available here.");
  await writeFile(r3.pdf, "Current source was moved.");
  expect(await open(original.slot, original.receipt)).toMatchObject({ code: 0, output: {
    status: "archived_issue_verified", supersededBy: { slot: updated.slot, receipt: updated.receipt },
    revisionIssue: { primary: { after: { source: { revision: "R02" } } }, sheets: [{ id: "changed-sheet" }] },
  } });
  expect(await open(updated.slot, updated.receipt)).toMatchObject({ code: 0, output: {
    revisionIssue: { primary: { before: { source: { revision: "R02" } }, after: { source: { revision: "R03" } } } },
  } });
  expect(await readFile(f.at("history", original.slot, "index.json"))).toEqual(oldSigned);
  expect(await readFile(f.at("history", original.slot, "handoff", "revision-index.json"))).toEqual(original.index);
  expect(await readFile(f.at("history", original.slot, "handoff", "handoff.pdf"))).toEqual(original.printed);
  await writeFile(f.at("history", updated.slot, "handoff", "revision-index.json"), original.index);
  expect(await open(updated.slot, updated.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/revision-index.json.*no longer matches/) });
  expect(await open(original.slot, original.receipt)).toMatchObject({ code: 0 });
}, 120_000);
