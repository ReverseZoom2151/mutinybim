/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { asElementId, asRevision, DEFAULT_SETTINGS, buildDeliverableMatrix, buildPhaseReadiness, issueVariantSnapshotPin,
  type ModelState, type DeliverableTemplate, type PhaseReadinessPlan } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";
import { runIssueVariantsCommand } from "../src/issue-variants";
import { parseModelFile } from "../src/model-file";

it("prepares real restricted PDFs only for the pinned ready phase and rechecks the exact input after rendering", async () => {
  const root = await mkdtemp(join(tmpdir(), "phase-prepare-"));
  const file = (name: string) => join(root, name);
  const meta = { version: 1, authoredRev: {}, partition: { level: "project", zone: "documents", discipline: "architecture" } } as const;
  const source: ModelState = { modelId: "example", revision: asRevision(14), settings: DEFAULT_SETTINGS, connections: [], elements: {
    sheet: { ...meta, kind: "sheet", id: asElementId("sheet"), number: "G-025", title: "Test", viewIds: [], props: { titleBlock: "ansi_b_mutinybim" } },
    note: { ...meta, kind: "drawing_item", id: asElementId("note"), shape: "text", ownerId: asElementId("sheet"), points: [{ x: 28, y: 30 }],
      textSize: 5, note: { space: "paper", box: { width: 290, height: null, rotation: 0 }, paragraphs: [{ runs: [{ text: "Synthetic only" }] }], lineSpacing: 1 } },
  } };
  const model = parseModelFile(JSON.stringify(source), "source.json");
  const selections = ["owner", "submission"].map(id => ({ id, name: id + " preview", projectLabel: "Example", monochrome: false,
    sheets: [{ sheetId: "sheet", number: "G-025", title: "Example", views: [], noteIds: ["note"] }] }));
  const scope = { phase: "basis", discipline: "layout", deliverable: "plan" };
  const parties = ["architecture", "structure"].map(role => ({ organizationId: role + "-practice", role }));
  const recipient = { organizationId: "specialist", role: "technology" };
  const template: DeliverableTemplate = { id: "training", version: "1", rules: [
    { phases: ["basis"], disciplines: ["layout"], requirements: [{ id: "plan", kind: "report", label: "Plan", requiredStanding: "reviewed" }] },
  ] };
  const plan: PhaseReadinessPlan = { id: "sample", version: "1", phases: [
    { id: "basis", label: "Basis", deliverables: [scope], freezeBy: parties },
    { id: "technology", label: "Technology", deliverables: [], prerequisites: [{ phaseId: "basis", recipient }] },
    { id: "consultant", label: "Consultant", deliverables: [], prerequisites: [{ phaseId: "basis", recipient: { ...recipient, role: "consultant" } }] },
  ] };
  const bytes = "Reviewed layout";
  const artifact = { sourceId: "file", revision: "1", digest: "sha384:" + createHash("sha384").update(bytes).digest("hex") };
  const deliveries = { receipts: [{ ...scope, artifact, receiptRef: "layout-copy" }], reviews: [{ ...scope, artifact, reviewRef: "review" }] };
  const matrix = buildDeliverableMatrix(model, template, deliveries);
  const basisDigest = buildPhaseReadiness(matrix, plan).rows[0]!.basisDigest!;
  const readiness = { freezes: parties.map(party => ({ phaseId: "basis", party, basisDigest, receiptRef: party.role + "-freeze" })),
    handoffs: [{ fromPhaseId: "basis", toPhaseId: "technology", recipient, basisDigest, receiptRef: "tech-copy" }] };
  const ready = buildPhaseReadiness(matrix, plan, readiness).rows[1]!;
  const review = { plan, template, deliveries, readiness, phaseId: ready.id, basisDigest: ready.basisDigest };
  for (const [name, data] of Object.entries({ model, selections })) await writeFile(file(name), JSON.stringify(data));
  await writeFile(file("layout"), bytes);
  let stdout = "";
  const prepare = async (overrides = {}, change?: "layout" | "review") => {
    await writeFile(file("review"), JSON.stringify({ ...review, ...overrides }));
    let reads = 0;
    return runIssueVariantsCommand(["prepare", file("model"), "--snapshot", issueVariantSnapshotPin(model),
      "--phase-review", file("review"), "--phase-input", "layout-copy", file("layout"), "--spec", file("selections"), "--out", file("out")],
    { readFile: async path => {
      if (change && path === file(change) && ++reads === 2) await writeFile(path, "replacement");
      return readFile(path);
    }, stdout: text => { stdout += text; }, stderr: () => {} });
  };
  await expect(prepare({ phaseId: "consultant", state: "ready" })).rejects.toThrow(/missing-handoff/);
  await expect(prepare({ readiness: { ...readiness, freezes: readiness.freezes.slice(0, 1) } })).rejects.toThrow(/missing-freeze/);
  await expect(prepare({ basisDigest })).rejects.toThrow(/basis changed/);
  const expired = { ...scope, allowWaiver: true, waiverWindow: { decisionRef: "temp", artifact, expiresAt: "2001-01-01T00:00:00.000Z" } };
  await expect(prepare({ template: { ...template, waivers: [{ ...scope, decisionRef: "temp", reason: "Synthetic temporary waiver" }] },
    plan: { ...plan, phases: [{ ...plan.phases[0], deliverables: [expired] }, ...plan.phases.slice(1)] },
    readiness: { ...readiness, asOf: "2000-01-01T00:00:00.000Z" } })).rejects.toThrow(/waiver-expired/);
  await expect(prepare({}, "review")).rejects.toThrow(/Phase review changed/);
  await expect(prepare({}, "layout")).rejects.toThrow(/Changed phase input/);
  expect(await readdir(root)).not.toContain("out");
  await writeFile(file("layout"), bytes);
  expect(await prepare()).toBe(0);
  expect(JSON.parse(stdout)).toMatchObject({ status: "prepared_not_issued", phase: { phaseId: "technology", basisDigest: ready.basisDigest } });
  for (const { id } of selections) {
    const pdf = await PDFDocument.load(await readFile(file("out/" + id + "/review.pdf")));
    expect(pdf.getPageCount()).toBe(1);
    expect(await readFile(file("out/" + id + "/receipt.json"), "utf8")).not.toMatch(/technology|layout-copy|tech-copy/);
  }
}, 120_000);
